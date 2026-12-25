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
"""
from __future__ import annotations

import json
import re
from typing import Any, Callable

from .errors import ConfigError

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
        for j, r in enumerate(responses):
            if not isinstance(r, dict) or ("returns" in r) == ("error" in r):
                problems.append(f"{where}.responses[{j}]: give exactly one of `returns` or `error`")
            elif "when" in r and not isinstance(r["when"], dict):
                problems.append(f"{where}.responses[{j}].when: must be an object of argument values")
            elif "error" in r and not isinstance(r["error"], str):
                problems.append(f"{where}.responses[{j}].error: must be a string")
    return problems


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


class MockToolbox:
    """The mock tools of one task. Pure and deterministic: the same call always returns the same string."""

    def __init__(self, tools: list[dict[str, Any]] | None):
        tools = list(tools or [])
        problems = validate_tools(tools)
        if problems:
            raise ConfigError("invalid mock tools: " + "; ".join(problems))
        from jsonschema import Draft202012Validator

        self._tools = {t["name"]: t for t in tools}
        self._validators = {n: Draft202012Validator(canonical_parameters(t.get("parameters"))) for n, t in self._tools.items()}

    @property
    def names(self) -> list[str]:
        return sorted(self._tools)

    def __bool__(self) -> bool:
        return bool(self._tools)

    def definitions(self) -> list[dict[str, Any]]:
        """[{name, description, parameters}] sorted by name. `parameters` is canonical, so both harnesses serve identical text."""
        return [{"name": n, "description": self._tools[n]["description"].strip(), "parameters": canonical_parameters(self._tools[n].get("parameters"))}
                for n in self.names]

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
        for r in self._tools[name]["responses"]:
            when = r.get("when")
            if when is None or all(k in args and args[k] == v for k, v in when.items()):
                return _dump({"error": r["error"]}) if "error" in r else _dump(r["returns"])
        return _dump({"error": f"no mock response defined for these arguments to {name}", "error_type": "no_mock_response"})


def make_handler(box: MockToolbox, name: str) -> Callable[..., str]:
    """A Hermes registry handler for one mock tool."""
    def handler(args: dict[str, Any], **_ctx: Any) -> str:
        return box.call(name, args)
    return handler


def validate_task(task: Any) -> None:
    """Config check run before a trial starts (and by the task tests): bad mock tools, a typo in disable_builtin_tools, or a tool_trace
    grader naming a tool that does not exist would otherwise surface as a mysterious failure. Raises ConfigError."""
    from .graders.tool_trace import referenced_tools

    box = MockToolbox(task.tools)
    problems = check_builtin_names(task.disable_builtin_tools)
    known = set(box.names) | BUILTIN_TOOLS
    from .graders.llm_judge import judge_problems

    for g in task.graders:
        if g.get("type") == "tool_trace":
            problems += [f"tool_trace refers to unknown tool {n!r}" for n in sorted(referenced_tools(g) - known)]
        elif g.get("type") == "llm_judge":
            problems += judge_problems(g, task.files, known)
    if problems:
        raise ConfigError("; ".join(problems))
