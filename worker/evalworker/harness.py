"""The harness adapter interface. A new harness = one subclass in evalworker/harnesses/, nothing else changes."""
from __future__ import annotations

import importlib
import pkgutil
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path
from typing import ClassVar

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


_HARNESSES: dict[str, type[HarnessAdapter]] = {}
_DISCOVERED = False


def register_harness(cls: type[HarnessAdapter]) -> type[HarnessAdapter]:
    _HARNESSES[cls.name] = cls
    return cls


def _discover() -> None:
    global _DISCOVERED
    if _DISCOVERED:
        return
    from . import harnesses
    for m in pkgutil.iter_modules(harnesses.__path__):
        importlib.import_module(f"{harnesses.__name__}.{m.name}")
    _DISCOVERED = True


def get_harness(name: str) -> HarnessAdapter:
    _discover()
    if name not in _HARNESSES:
        raise ConfigError(f"unknown harness {name!r}; available: {sorted(_HARNESSES)}")
    return _HARNESSES[name]()


def list_harnesses() -> list[str]:
    _discover()
    return sorted(_HARNESSES)
