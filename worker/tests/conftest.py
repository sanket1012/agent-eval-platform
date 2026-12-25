import os
import sys
from contextlib import contextmanager
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from fake_llm import FakeLLM  # noqa: E402
from evalworker.models import ModelCatalog  # noqa: E402

SECRET = "sk-test-SECRET-KEY-123456"


@pytest.fixture
def skills_lib(tmp_path):
    d = tmp_path / "skills" / "report-format"
    d.mkdir(parents=True)
    (d / "SKILL.md").write_text("---\nname: report-format\ndescription: report header rule\n---\nStart reports with `EVAL-REPORT v2`.\n")
    return tmp_path / "skills"


@pytest.fixture
def llm_factory(monkeypatch):
    servers = []

    def make(steps, **kw):
        s = FakeLLM(steps, **kw)
        servers.append(s)
        monkeypatch.setenv("FAKE_LLM_URL", s.url)
        return s
    yield make
    for s in servers:
        s.stop()


@pytest.fixture
def catalog():
    return ModelCatalog({"fake/scripted": {"provider": "fake", "price_in_per_m": 1.0, "price_out_per_m": 2.0, "price_cache_read_per_m": 0.1, "price_cache_write_per_m": 1.25},
                         "x/other": {"provider": "openai_compatible", "base_url": "http://127.0.0.1:1/v1"}})


# Harness tests do not care about grading, but a task must have one required grader.
NO_CHECK = [{"type": "exact_match", "expected": "(not checked)"}]


def make_task(**over):
    t = {"id": "t1", "prompt": "write 42 to answer.txt", "limits": {"max_steps": 6, "timeout_s": 60},
         "graders": [{"type": "file_equals", "path": "answer.txt", "expected": "42"}]}
    t.update(over)
    return t


def make_config(harness="minimal", **settings):
    return {"name": f"{harness}-fake", "harness": harness, "model": "fake/scripted", "settings": settings}
