"""Task-set quality gate. For EVERY task in tasks/*.yaml:
  * its `reference` solution must PASS the graders (the task is solvable, the grader is not broken),
  * a null attempt (seed files untouched, empty answer) must FAIL (the grader is not vacuous),
  * a shape check (unique id == filename, reference present, hidden test files not leaked into the agent-visible seed).
The LLM judge is stubbed here (mechanics only); tests/test_judge_real.py checks it against the live judge.
"""
import os
import shutil
from collections import Counter
from pathlib import Path

import pytest
import yaml

from evalworker.graders import GradeContext, grade_task
from evalworker.mocktools import MockToolbox, validate_task
from evalworker.trace import _is_error
from evalworker.types import TaskSpec

TASKS_DIR = Path(os.environ.get("TASKS_DIR", Path(__file__).resolve().parents[2] / "tasks"))
FILES = sorted(TASKS_DIR.glob("*.yaml"))
pytestmark = pytest.mark.skipif(not FILES, reason="no tasks dir mounted")


def load(path):
    raw = yaml.safe_load(path.read_text())
    ref = raw.pop("reference", None)       # the API strips exactly this key; everything else reaches the worker unchanged
    return raw, ref


def reference_run(task: TaskSpec, ref: dict) -> tuple[list[dict], dict | None]:
    """What a perfect agent leaves behind: the trace of the reference's tool calls, answered by the task's own mock tools,
    and the final state of those tools (None for a stateless task)."""
    box = MockToolbox(task.tools, task.initial_state)
    events = []
    for i, c in enumerate(ref.get("tool_calls") or []):
        cid, mock = f"ref{i}", c["tool"] in box.names
        result = box.call(c["tool"], c.get("args", {}))
        flag = {"mock": True} if mock else {}
        events.append({"kind": "tool_call", "tool_name": c["tool"], "tool_call_id": cid, "arguments": c.get("args", {}), **flag})
        events.append({"kind": "tool_result", "tool_name": c["tool"], "tool_call_id": cid, "result": result, "is_error": _is_error(result), **flag})
    return events, (box.snapshot() if box.stateful else None)


def seed(ws: Path, task: TaskSpec):
    for rel, content in task.files.items():
        p = ws / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content)


@pytest.fixture(autouse=True)
def stub_judge(monkeypatch):
    """judge says 'all criteria met' iff the submission is non-trivial; the live behaviour is tested elsewhere."""
    from evalworker.graders import llm_judge as lj
    from evalworker.types import Usage

    def fake(catalog, model_id, user_prompt, criteria, *, use_cache=True, **_ignored):
        return lj.Verdict([{"id": c["id"], "met": True, "evidence": "stub"} for c in criteria], Usage(), model_id)
    monkeypatch.setattr(lj, "call_judge", fake)


@pytest.mark.parametrize("path", FILES, ids=[p.stem for p in FILES])
def test_reference_passes_and_null_fails(path, tmp_path):
    raw, ref = load(path)
    assert ref is not None, "every task needs a `reference` solution (used to validate the graders)"
    task = TaskSpec.from_dict(raw)
    assert path.stem == task.id, "file name must equal task id"
    validate_task(task)      # mock tools, disable_builtin_tools and tool_trace references are consistent

    # null attempt must fail
    null_ws = tmp_path / "null"
    null_ws.mkdir()
    seed(null_ws, task)
    untouched = MockToolbox(task.tools, task.initial_state)
    _, passed, results = grade_task(GradeContext(task=task, workspace=null_ws, final_response="", mock_state=untouched.snapshot() if untouched.stateful else None))
    assert not passed, f"null attempt passes!? {[r.reasoning for r in results]}"

    # reference must pass
    ws = tmp_path / "ref"
    ws.mkdir()
    seed(ws, task)
    for rel in ref.get("remove", []):
        (ws / rel).unlink()
    for rel, content in (ref.get("files") or {}).items():
        p = ws / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content)
    events, state = reference_run(task, ref)
    score, passed, results = grade_task(GradeContext(task=task, workspace=ws, final_response=ref.get("final", ""), events=events, mock_state=state))
    assert passed, "reference solution fails its own graders:\n" + "\n".join(f"{r.grader}: {r.score} {r.reasoning[:300]}" for r in results if not r.passed)
    assert score == pytest.approx(1.0)


def test_set_shape_and_mix():
    specs = [TaskSpec.from_dict(load(p)[0]) for p in FILES]
    ids = [s.id for s in specs]
    assert len(ids) == len(set(ids))
    assert len(specs) >= 20, "assignment requires at least 20 tasks"
    kinds = Counter(g["type"] for s in specs for g in s.graders)
    assert {"pytest", "llm_judge", "exact_match", "file_equals"} <= set(kinds), kinds
    cats = Counter(s.category for s in specs)
    assert cats["memory"] >= 3 and cats["skill"] >= 3 and cats["llm-judge"] >= 3, cats
    # hidden test files must not be visible to the agent through the seed
    for s in specs:
        hidden = {n for g in s.graders if g["type"] == "pytest" for n in g["files"]}
        assert not hidden & set(s.files), f"{s.id}: hidden test file also seeded"
