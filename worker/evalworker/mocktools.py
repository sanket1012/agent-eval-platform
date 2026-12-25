"""Task-level mock tools: tools a task defines itself, answered from fixtures in the task spec.

One class, used by BOTH harnesses, so the schema the model sees and the answer it gets back are the same everywhere:
  MockToolbox(task.tools).definitions()    -> the function schemas offered to the model
  MockToolbox(task.tools).call(name, args) -> the deterministic JSON string returned as the tool result

Task YAML (all optional; a task without `tools` behaves exactly as before):

  tools:
    - name: lookup_order
      description: Look up an order by id.
      parameters: {type: object, properties: {order_id: {type: string}}, required: [order_id], additionalProperties: false}
      responses:                        # first match wins; `when` = these arguments must be equal; no `when` = fallback
        - when: {order_id: "A-100"}
          returns: {status: delivered}  # any JSON value
        - error: "order not found"      # an error result: {"error": "order not found"}
  disable_builtin_tools: all            # or a list of built-in tool names, e.g. [terminal, write_file]

Fixtures never touch disk: the toolbox lives in the memory of the trial process, so the agent can only learn a response by calling
the tool. Arguments are validated against the task's JSON Schema; a bad call gets a fixed error (error_type "invalid_arguments")
and is recorded in the trace like any other call.

STATEFUL TOOLS (optional). A task may declare an initial state and let successful calls change it, so the OUTCOME of a state-changing
task can be verified from the real final state (grader `state_equals`) instead of from what the agent says or what a tool replied:

  initial_state: {orders: {ORD-101: {status: confirmed}}}
  tools:
    - name: cancel_order
      parameters: {type: object, properties: {order_id: {type: string, pattern: "^ORD-[0-9]+$"}}, required: [order_id], additionalProperties: false}
      responses:
        - if_state: [{path: "orders.{order_id}.status", equals: confirmed}]     # extra condition on the CURRENT state (all must hold)
          effects: [{set: "orders.{order_id}.status", to: cancelled}]           # applied only when this response is chosen and is not an error
          returns: {order_id: {$arg: order_id}, status: {$state: "orders.{order_id}.status"}}
        - if_state: [{path: "orders.{order_id}.status", equals: cancelled}]
          error: "order is already cancelled"
        - error: "order not found, or it cannot be cancelled"

  * paths are dotted keys; `{arg}` inside a path is replaced by that argument, which must be a string or integer of letters, digits,
    `_`, `-` or `:` (no dots), so an argument can pick a key but can never walk out of the path the task author wrote.
  * effects: set (path, to), delete (path), append (path, value), increment (path, by=1). Value expressions {$arg: name} and
    {$state: path} are resolved when the call runs. All effects of one call are applied together or not at all.
  * The state lives only in this object. One toolbox is created per trial attempt (a retry is a new process, so it starts from
    initial_state again) and is shared by every phase of that attempt. The agent has no tool that reads or writes the state except
    the declared ones, and the expected values of the graders are never given to the trial process's tools.
  * Tools without if_state/effects/initial_state behave exactly as before.
"""
from __future__ import annotations

import copy
import json
import re
import threading
from typing import Any, Callable

from .errors import ConfigError
from .jsoneq import json_eq

NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,63}$")

# Built-in tool names across both harnesses. Mock tools may not reuse one, and `disable_builtin_tools` must name one of them
# (a typo would silently disable nothing, which defeats a controlled experiment). api/src/toolschema.ts keeps the same list.
BUILTIN_TOOLS = frozenset({"terminal", "read_file", "write_file", "list_dir", "patch", "search_files", "process_manage",
                           "memory", "skills_list", "skill_view", "skill_manage"})

# The JSON Schema keywords a mock tool may use. These are exactly the ones Hermes leaves untouched when it sanitizes tool schemas,
# so the model is shown the same schema by both harnesses. api/src/toolschema.ts enforces the same list when a task is saved.
SCHEMA_KEYWORDS = frozenset({"type", "properties", "required", "additionalProperties", "items", "enum", "const", "description", "title",
                             "minimum", "maximum", "minLength", "maxLength", "pattern", "minItems", "maxItems"})
SCHEMA_TYPES = frozenset({"object", "array", "string", "number", "integer", "boolean", "null"})


def schema_problems(schema: Any, path: str = "parameters") -> list[str]:
    """Why a parameters schema is not allowed (empty = fine)."""
    if not isinstance(schema, dict):
        return [f"{path}: must be an object"]
    out: list[str] = []
    for k, v in schema.items():
        if k not in SCHEMA_KEYWORDS:
            out.append(f"{path}: keyword {k!r} is not supported (allowed: {', '.join(sorted(SCHEMA_KEYWORDS))})")
        elif k == "type" and not (isinstance(v, str) and v in SCHEMA_TYPES):
            out.append(f"{path}.type {v!r}: must be one of {', '.join(sorted(SCHEMA_TYPES))} (a single type, not a list)")
        elif k == "properties":
            if not isinstance(v, dict):
                out.append(f"{path}.properties: must be an object")
            else:
                for pk, pv in v.items():
                    out += schema_problems(pv, f"{path}.properties.{pk}")
        elif k == "items":
            out += schema_problems(v, f"{path}.items")
        elif k == "required" and not (isinstance(v, list) and all(isinstance(x, str) for x in v)):
            out.append(f"{path}.required: must be a list of strings")
        elif k == "enum" and not isinstance(v, list):
            out.append(f"{path}.enum: must be a list")
    return out


def canonical_parameters(schema: dict[str, Any] | None) -> dict[str, Any]:
    """The parameters object exactly as every harness serves it: type object, with `properties` and `required` always present."""
    p = dict(schema or {})
    p["type"] = "object"
    p.setdefault("properties", {})
    p.setdefault("required", [])
    return p


def check_builtin_names(names: Any) -> list[str]:
    if names in (None, [], "all"):
        return []
    if not isinstance(names, list) or not all(isinstance(n, str) for n in names):
        return ["disable_builtin_tools: must be \"all\" or a list of tool names"]
    return [f"disable_builtin_tools: unknown built-in tool {n!r} (known: {', '.join(sorted(BUILTIN_TOOLS))})" for n in names if n not in BUILTIN_TOOLS]


def validate_tools(tools: list[dict[str, Any]]) -> list[str]:
    """Everything that can be checked about a task's tool definitions without running anything."""
    from jsonschema import Draft202012Validator

    problems: list[str] = []
    seen: set[str] = set()
    for i, t in enumerate(tools):
        where = f"tools[{i}]"
        name = t.get("name")
        if not isinstance(name, str) or not NAME_RE.match(name):
            problems.append(f"{where}.name: must match {NAME_RE.pattern}")
            continue
        where = f"tool {name!r}"
        if name in seen:
            problems.append(f"{where}: duplicate name")
        seen.add(name)
        if name in BUILTIN_TOOLS:
            problems.append(f"{where}: clashes with a built-in tool name")
        if not str(t.get("description") or "").strip():
            problems.append(f"{where}: needs a description (the model only knows the tool from it)")
        params = t.get("parameters") or {"type": "object", "properties": {}}
        sp = schema_problems(params)
        problems += [f"{where}: {p}" for p in sp]
        if not sp:
            try:
                Draft202012Validator.check_schema(params)
            except Exception as exc:  # noqa: BLE001 - jsonschema.SchemaError
                problems.append(f"{where}: invalid JSON Schema: {str(exc).splitlines()[0]}")
            if isinstance(params, dict) and params.get("type", "object") != "object":
                problems.append(f"{where}: parameters.type must be object")
        responses = t.get("responses")
        if not isinstance(responses, list) or not responses:
            problems.append(f"{where}: needs at least one response")
            continue
        props = set((params.get("properties") or {})) if isinstance(params, dict) and isinstance(params.get("properties", {}), dict) else set()
        for j, r in enumerate(responses):
            if not isinstance(r, dict) or ("returns" in r) == ("error" in r):
                problems.append(f"{where}.responses[{j}]: give exactly one of `returns` or `error`")
            elif "when" in r and not isinstance(r["when"], dict):
                problems.append(f"{where}.responses[{j}].when: must be an object of argument values")
            elif "error" in r and not isinstance(r["error"], str):
                problems.append(f"{where}.responses[{j}].error: must be a string")
            if isinstance(r, dict):
                problems += response_problems(r, f"{where}.responses[{j}]", props)
    return problems


# ---- state paths and effects -----------------------------------------------------------------------------------------
SAFE_KEY_RE = re.compile(r"^[A-Za-z0-9_:\-]{1,64}$")                    # a key built from an argument: never a dot, so it cannot walk the path
_SEGMENT_RE = re.compile(r"^(?:[A-Za-z0-9_:\-]|\{[A-Za-z_][A-Za-z0-9_]*\})+$")
_TEMPLATE_RE = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")
EFFECT_OPS = ("set", "delete", "append", "increment")
_RESPONSE_KEYS = frozenset({"when", "returns", "error", "if_state", "effects"})


class StateError(Exception):
    """A state path or value could not be resolved for this call. The call returns an error result and changes nothing."""


def path_problems(path: Any, where: str, props: set[str] | None = None) -> list[str]:
    """Static check of a state path ("orders.{order_id}.status"). `props`: the tool's parameter names, when the path may use {arg} templates."""
    if not isinstance(path, str) or not path:
        return [f"{where}: path must be a non-empty string"]
    out = []
    for seg in path.split("."):
        if not _SEGMENT_RE.match(seg):
            out.append(f"{where}: bad path segment {seg!r} in {path!r} (letters, digits, _ - : and {{argument}} only, dots separate keys)")
            continue
        for name in _TEMPLATE_RE.findall(seg):
            if props is None:
                out.append(f"{where}: {{{name}}} is only allowed in a tool's paths, not here")
            elif name not in props:
                out.append(f"{where}: {{{name}}} is not a parameter of this tool")
    return out


def _expr_problems(v: Any, where: str, props: set[str]) -> list[str]:
    if isinstance(v, dict):
        if set(v) == {"$arg"}:
            return [] if isinstance(v["$arg"], str) and v["$arg"] in props else [f"{where}: $arg must name a parameter of this tool"]
        if set(v) == {"$state"}:
            return path_problems(v["$state"], f"{where}.$state", props)
        return [p for k, x in v.items() for p in _expr_problems(x, f"{where}.{k}", props)]
    if isinstance(v, list):
        return [p for i, x in enumerate(v) for p in _expr_problems(x, f"{where}[{i}]", props)]
    return []


def _uses_state(v: Any) -> bool:
    if isinstance(v, dict):
        return set(v) == {"$state"} or any(_uses_state(x) for x in v.values())
    return isinstance(v, list) and any(_uses_state(x) for x in v)


def response_problems(r: dict[str, Any], where: str, props: set[str]) -> list[str]:
    """The stateful keys of one response: if_state, effects (and $arg / $state expressions)."""
    out: list[str] = []
    for k in r:
        if k not in _RESPONSE_KEYS:
            out.append(f"{where}: unknown key {k!r} (allowed: {', '.join(sorted(_RESPONSE_KEYS))})")
    conds = r.get("if_state", [])
    if not isinstance(conds, list):
        out.append(f"{where}.if_state: must be a list of conditions")
        conds = []
    for i, c in enumerate(conds):
        w = f"{where}.if_state[{i}]"
        if not isinstance(c, dict) or set(c) - {"path", "equals", "exists"} or ("equals" in c) == ("exists" in c):
            out.append(f"{w}: needs `path` and exactly one of `equals` or `exists`")
            continue
        out += path_problems(c.get("path"), w, props)
        if "exists" in c and not isinstance(c["exists"], bool):
            out.append(f"{w}.exists: must be true or false")
        if "equals" in c:
            out += _expr_problems(c["equals"], f"{w}.equals", props)
    effects = r.get("effects", [])
    if not isinstance(effects, list):
        out.append(f"{where}.effects: must be a list")
        effects = []
    if effects and "error" in r:
        out.append(f"{where}: an error response cannot have effects (only a successful call changes state)")
    for i, e in enumerate(effects):
        w = f"{where}.effects[{i}]"
        ops = [k for k in EFFECT_OPS if isinstance(e, dict) and k in e]
        if not isinstance(e, dict) or len(ops) != 1:
            out.append(f"{w}: needs exactly one of {', '.join(EFFECT_OPS)}")
            continue
        op = ops[0]
        allowed = {"set": {"set", "to"}, "delete": {"delete"}, "append": {"append", "value"}, "increment": {"increment", "by"}}[op]
        if set(e) - allowed:
            out.append(f"{w}: unknown key(s) {sorted(set(e) - allowed)} for {op}")
        out += path_problems(e[op], w, props)
        need = {"set": "to", "append": "value"}.get(op)
        if need and need not in e:
            out.append(f"{w}: {op} needs `{need}`")
        for k in ("to", "value"):
            if k in e:
                out += _expr_problems(e[k], f"{w}.{k}", props)
        if op == "increment" and "by" in e and (isinstance(e["by"], bool) or not isinstance(e["by"], (int, float))):
            out.append(f"{w}.by: must be a number")
    if "returns" in r:
        out += _expr_problems(r["returns"], f"{where}.returns", props)
    return out


def state_problems(state: Any) -> list[str]:
    if state is None:
        return []
    if not isinstance(state, dict):
        return ["initial_state: must be an object"]
    try:
        json.dumps(state)
    except (TypeError, ValueError):
        return ["initial_state: must be plain JSON (objects, lists, strings, numbers, booleans, null)"]
    return []


def get_path(state: Any, segments: list[str]) -> tuple[bool, Any]:
    """(found, value). Walks objects by key and lists by integer index."""
    cur = state
    for seg in segments:
        if isinstance(cur, dict) and seg in cur:
            cur = cur[seg]
        elif isinstance(cur, list) and seg.isdigit() and int(seg) < len(cur):
            cur = cur[int(seg)]
        else:
            return False, None
    return True, cur


def literal_segments(path: str) -> list[str]:
    """Segments of a path without templates (graders' `path`). Raises ValueError for anything else."""
    problems = path_problems(path, "path", None)
    if problems:
        raise ValueError(problems[0])
    return path.split(".")


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


class MockToolbox:
    """The mock tools of one task and, if the task uses it, their state. Deterministic: the same sequence of calls from the same
    initial state always returns the same strings and ends in the same state. One instance per trial attempt (see module docstring)."""

    def __init__(self, tools: list[dict[str, Any]] | None, initial_state: dict[str, Any] | None = None):
        tools = list(tools or [])
        problems = validate_tools(tools) + state_problems(initial_state)
        if problems:
            raise ConfigError("invalid mock tools: " + "; ".join(problems))
        from jsonschema import Draft202012Validator

        self._tools = {t["name"]: t for t in tools}
        self._validators = {n: Draft202012Validator(canonical_parameters(t.get("parameters"))) for n, t in self._tools.items()}
        self._state: dict[str, Any] = copy.deepcopy(initial_state) if initial_state else {}
        self._lock = threading.Lock()       # Hermes may run tool calls of one turn in parallel; a call is atomic
        self.stateful = initial_state is not None or any(
            "if_state" in r or "effects" in r or _uses_state(r.get("returns")) for t in tools for r in t["responses"])

    @property
    def names(self) -> list[str]:
        return sorted(self._tools)

    def __bool__(self) -> bool:
        return bool(self._tools)

    def snapshot(self) -> dict[str, Any]:
        """A copy of the current state: what `state_equals` verifies."""
        with self._lock:
            return copy.deepcopy(self._state)

    def definitions(self) -> list[dict[str, Any]]:
        """[{name, description, parameters}] sorted by name. `parameters` is canonical, so both harnesses serve identical text."""
        return [{"name": n, "description": self._tools[n]["description"].strip(), "parameters": canonical_parameters(self._tools[n].get("parameters"))}
                for n in self.names]

    # -- state ---------------------------------------------------------------------------------------------------------
    @staticmethod
    def _segments(path: str, args: dict[str, Any]) -> list[str]:
        def fill(m: re.Match) -> str:
            v = args.get(m.group(1))
            if isinstance(v, bool) or not isinstance(v, (str, int)) or not SAFE_KEY_RE.match(str(v)):
                raise StateError(f"argument {m.group(1)!r} cannot be used as a state key")
            return str(v)
        return [_TEMPLATE_RE.sub(fill, seg) for seg in path.split(".")]

    def _resolve(self, v: Any, args: dict[str, Any], state: dict[str, Any]) -> Any:
        if isinstance(v, dict):
            if set(v) == {"$arg"}:
                if v["$arg"] not in args:
                    raise StateError(f"argument {v['$arg']!r} was not given")
                return copy.deepcopy(args[v["$arg"]])
            if set(v) == {"$state"}:
                found, val = get_path(state, self._segments(v["$state"], args))
                if not found:
                    raise StateError(f"no state at {v['$state']!r}")
                return copy.deepcopy(val)
            return {k: self._resolve(x, args, state) for k, x in v.items()}
        if isinstance(v, list):
            return [self._resolve(x, args, state) for x in v]
        return v

    def _holds(self, conds: list[dict[str, Any]], args: dict[str, Any]) -> bool:
        for c in conds:
            try:
                found, val = get_path(self._state, self._segments(c["path"], args))
                if "exists" in c:
                    if found != c["exists"]:
                        return False
                elif not (found and json_eq(val, self._resolve(c["equals"], args, self._state))):
                    return False
            except StateError:
                return False        # an unusable key can match nothing: the call falls through to the next response
        return True

    def _apply(self, effects: list[dict[str, Any]], args: dict[str, Any]) -> dict[str, Any]:
        """The new state after all effects, or StateError (nothing is committed)."""
        new = copy.deepcopy(self._state)
        for e in effects:
            op = next(k for k in EFFECT_OPS if k in e)
            segs = self._segments(e[op], args)
            parent: Any = new
            for seg in segs[:-1]:
                if not isinstance(parent, dict):
                    raise StateError(f"cannot write below a non-object at {e[op]!r}")
                parent = parent.setdefault(seg, {})
            if not isinstance(parent, dict):
                raise StateError(f"cannot write below a non-object at {e[op]!r}")
            key = segs[-1]
            if op == "set":
                parent[key] = self._resolve(e["to"], args, new)
            elif op == "delete":
                parent.pop(key, None)
            elif op == "append":
                cur = parent.setdefault(key, [])
                if not isinstance(cur, list):
                    raise StateError(f"{e[op]!r} is not a list")
                cur.append(self._resolve(e["value"], args, new))
            else:
                cur = parent.get(key, 0)
                by = e.get("by", 1)
                if isinstance(cur, bool) or not isinstance(cur, (int, float)):
                    raise StateError(f"{e[op]!r} is not a number")
                parent[key] = cur + by
        return new

    # -- calls ---------------------------------------------------------------------------------------------------------
    def call(self, name: str, args: Any) -> str:
        """Run one call. `args` is the raw JSON string from the model or an already parsed object."""
        if name not in self._tools:
            return _dump({"error": f"unknown tool {name!r}", "error_type": "unknown_tool"})
        if isinstance(args, (str, bytes)):
            try:
                args = json.loads(args or "{}")
            except ValueError:
                return _dump({"error": f"invalid arguments for {name}: arguments are not valid JSON", "error_type": "invalid_arguments"})
        if not isinstance(args, dict):
            return _dump({"error": f"invalid arguments for {name}: expected a JSON object", "error_type": "invalid_arguments"})
        errs = sorted(f"{'/'.join(map(str, e.absolute_path)) or '(root)'}: {e.message}" for e in self._validators[name].iter_errors(args))
        if errs:
            return _dump({"error": f"invalid arguments for {name}: " + "; ".join(errs), "error_type": "invalid_arguments"})
        with self._lock:
            for r in self._tools[name]["responses"]:
                when = r.get("when")
                if when is not None and not all(k in args and json_eq(args[k], v) for k, v in when.items()):
                    continue
                if not self._holds(r.get("if_state", []), args):
                    continue
                if "error" in r:
                    return _dump({"error": r["error"]})
                try:
                    new = self._apply(r["effects"], args) if r.get("effects") else self._state
                    out = self._resolve(r["returns"], args, new)
                except StateError as exc:
                    return _dump({"error": f"{name} could not be applied: {exc}", "error_type": "state_error"})
                self._state = new
                return _dump(out)
        return _dump({"error": f"no mock response defined for these arguments to {name}", "error_type": "no_mock_response"})


def make_handler(box: MockToolbox, name: str) -> Callable[..., str]:
    """A Hermes registry handler for one mock tool."""
    def handler(args: dict[str, Any], **_ctx: Any) -> str:
        return box.call(name, args)
    return handler


def validate_task(task: Any) -> None:
    """Config check run before a trial starts (and by the task tests): bad mock tools, malformed graders, a typo in disable_builtin_tools,
    or a tool_trace grader naming a tool that does not exist would otherwise surface as a mysterious failure. Raises ConfigError."""
    from .graders.llm_judge import judge_problems
    from .graders.tool_trace import referenced_tools
    from .graders.validation import graders_problems

    problems = graders_problems(task.graders)
    box = MockToolbox(task.tools, task.initial_state)
    problems += check_builtin_names(task.disable_builtin_tools)
    if problems:
        raise ConfigError("; ".join(problems))      # the rest assumes well-formed graders
    if any(g["type"] == "state_equals" for g in task.graders) and not box.stateful:
        problems.append("state_equals needs stateful mock tools (an `initial_state`, or tools with `if_state` / `effects`)")
    known = set(box.names) | BUILTIN_TOOLS
    for g in task.graders:
        if g["type"] == "tool_trace":
            problems += [f"tool_trace refers to unknown tool {n!r}" for n in sorted(referenced_tools(g) - known)]
        elif g["type"] == "llm_judge":
            problems += judge_problems(g, task.files, known)
    if problems:
        raise ConfigError("; ".join(problems))
