"""Core data types shared by adapters, the trial runner, graders and the DB layer."""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from typing import Any


def canonical_hash(obj: Any) -> str:
    """Stable content hash used to version tasks and configs."""
    blob = json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode()).hexdigest()[:16]


@dataclass
class Limits:
    max_steps: int = 20
    timeout_s: int = 300


@dataclass
class TaskSpec:
    id: str
    category: str = "general"
    description: str = ""
    difficulty: str = ""
    phases: list[str] = field(default_factory=list)   # one prompt per phase; phases share workspace + memory
    files: dict[str, str] = field(default_factory=dict)  # seeded into the workspace
    graders: list[dict[str, Any]] = field(default_factory=list)
    limits: Limits = field(default_factory=Limits)
    tags: list[str] = field(default_factory=list)
    persist_workspace: bool = False    # phases are separate sessions: by default only MEMORY carries over, not files
    session: str = "separate"          # "separate": every phase is a new session (only memory carries over). "shared": the phases are ONE
                                       # conversation: each phase sees all earlier turns (messages, tool calls, tool results); workspace is kept
    tools: list[dict[str, Any]] = field(default_factory=list)          # task-level mock tools (see mocktools.py)
    disable_builtin_tools: Any = None  # "all" or a list of built-in tool names the agent may not use
    initial_state: dict[str, Any] | None = None   # starting state of stateful mock tools (see mocktools.py); None = stateless task

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "TaskSpec":
        d = dict(d)
        phases = d.pop("phases", None) or ([d.pop("prompt")] if "prompt" in d else [])
        d.pop("prompt", None)
        if not phases:
            raise ValueError(f"task {d.get('id')!r} has no prompt/phases")
        limits = Limits(**d.pop("limits", {}))
        if d.get("session", "separate") not in ("separate", "shared"):
            raise ValueError(f"task {d.get('id')!r}: session must be 'separate' or 'shared', got {d['session']!r}")
        return cls(phases=list(phases), limits=limits, **d)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ConfigSpec:
    """What is being compared: harness x model x settings. Immutable once stored."""
    name: str
    harness: str
    model: str
    settings: dict[str, Any] = field(default_factory=dict)
    version: int = 1

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "ConfigSpec":
        return cls(**d)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def get(self, key: str, default: Any = None) -> Any:
        return self.settings.get(key, default)

    def effective_max_steps(self, task: TaskSpec) -> int:
        return int(self.settings.get("max_steps") or task.limits.max_steps)


@dataclass
class ResolvedModel:
    id: str                       # catalog id, e.g. "anthropic/claude-haiku-5.5"
    provider: str                 # routing: openrouter | openai_compatible | fake
    base_url: str
    api_key: str = field(default="", repr=False)
    price_in_per_m: float | None = None
    price_out_per_m: float | None = None
    price_cache_read_per_m: float | None = None    # None -> billed at the input price
    price_cache_write_per_m: float | None = None
    api_name: str = ""            # name the provider's API expects, when it differs from the catalog id

    @property
    def wire_name(self) -> str:
        return self.api_name or self.id


@dataclass
class Usage:
    """input_tokens is ALWAYS the total prompt size = uncached + cache_read + cache_write.
    Harnesses report this differently (Hermes excludes cached tokens, OpenAI-style APIs include them); each adapter
    normalizes to this definition so token counts and costs are comparable across harnesses."""
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    reasoning_tokens: int = 0
    api_calls: int = 0
    steps: int = 0                # tool-calling iterations
    cost_usd: float | None = None
    latency_s: float = 0.0

    def add(self, other: "Usage") -> None:
        for f in ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens", "api_calls", "steps"):
            setattr(self, f, getattr(self, f) + getattr(other, f))
        self.latency_s += other.latency_s
        if other.cost_usd is not None:
            self.cost_usd = (self.cost_usd or 0.0) + other.cost_usd

    @property
    def total_tokens(self) -> int:
        return self.input_tokens + self.output_tokens


@dataclass
class HarnessResult:
    """What a harness adapter returns for one phase. Messages are OpenAI-style dicts."""
    messages: list[dict[str, Any]]
    final_response: str
    usage: Usage
    exit_reason: str              # completed | step_limit | token_budget | agent_error
    error: str | None = None
    tool_timings: dict[str, dict[str, float]] = field(default_factory=dict)  # tool_call_id -> {start,end} epoch s
    meta: dict[str, Any] = field(default_factory=dict)


@dataclass
class GradeResult:
    grader: str
    score: float                  # 0..1
    passed: bool
    reasoning: str = ""
    details: dict[str, Any] = field(default_factory=dict)
