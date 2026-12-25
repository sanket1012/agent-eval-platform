"""The harness adapter interface. A new harness = one subclass in evalworker/harnesses/, nothing else changes."""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, ClassVar

from .errors import ConfigError
from .types import ConfigSpec, HarnessResult, ResolvedModel, TaskSpec


@dataclass
class TrialDirs:
    root: Path
    workspace: Path     # the agent's working directory; graders inspect it afterwards
    home: Path          # harness state: memories/, skills/, sessions. Fresh per trial.
    out: Path           # runner output (never visible to the agent's workspace)

    @property
    def memory_dir(self) -> Path:
        return self.home / "memories"

    @property
    def skills_dir(self) -> Path:
        return self.home / "skills"


@dataclass
class PhaseContext:
    task: TaskSpec
    config: ConfigSpec
    model: ResolvedModel
    dirs: TrialDirs
    prompt: str
    phase_index: int
    max_steps: int
    deadline_s: float            # remaining wall-clock budget for this phase
    box: Any = None              # the trial's MockToolbox, shared by all phases (so mock state persists across them)
    history: list = field(default_factory=list)   # task.session == 'shared': every message of the earlier phases (OpenAI-style, no system message); else empty

    def toolbox(self):
        """The mock tools (and their state) of THIS trial attempt. Every harness gets its toolbox here, never by building its own,
        so state semantics are identical everywhere and survive from one phase to the next."""
        if self.box is None:
            from .mocktools import MockToolbox
            self.box = MockToolbox(self.task.tools, self.task.initial_state)
        return self.box


class HarnessAdapter(ABC):
    name: ClassVar[str]
    # Maps this harness's tool names onto trace event kinds the UI/analysis understand.
    tool_kinds: ClassVar[dict[str, str]] = {}

    def validate_config(self, config: ConfigSpec) -> list[str]:
        """Return a list of human-readable problems; empty means OK."""
        return []

    @abstractmethod
    def run_phase(self, ctx: PhaseContext) -> HarnessResult:
        """Run one prompt to completion. Must raise InfraError for provider/platform failures
        and return exit_reason='agent_error' for failures that are the agent's own."""


def get_harness(name: str) -> HarnessAdapter:
    from .harnesses import HARNESSES   # imported here: the adapters import this module for HarnessAdapter
    if name not in HARNESSES:
        raise ConfigError(f"unknown harness {name!r}; available: {sorted(HARNESSES)}")
    return HARNESSES[name]()


def list_harnesses() -> list[str]:
    from .harnesses import HARNESSES
    return sorted(HARNESSES)
