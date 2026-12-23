"""Live-judge smoke: each judge task's reference answer must pass the REAL judge. Costs a few cents; opt-in:
   RUN_REAL_JUDGE=1 OPENROUTER_API_KEY=... scripts/test-worker.sh tests/test_judge_real.py -q"""
import os
from pathlib import Path

import pytest
import yaml

from evalworker.graders import GradeContext, grade_task
from evalworker.models import ModelCatalog
from evalworker.types import TaskSpec

pytestmark = pytest.mark.skipif(not (os.environ.get("RUN_REAL_JUDGE") and os.environ.get("OPENROUTER_API_KEY")), reason="opt-in live test")
TASKS = sorted(p for p in Path(os.environ.get("TASKS_DIR", "/tasks")).glob("*.yaml") if yaml.safe_load(p.read_text()).get("category") == "llm-judge")


@pytest.mark.parametrize("path", TASKS, ids=[p.stem for p in TASKS])
def test_reference_passes_live_judge(path, tmp_path):
    raw = yaml.safe_load(path.read_text())
    ref = raw.pop("reference")
    task = TaskSpec.from_dict(raw)
    for rel, content in {**task.files, **(ref.get("files") or {})}.items():
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text(content)
    os.environ["JUDGE_CACHE_DIR"] = str(tmp_path / "cache")
    score, passed, rs = grade_task(GradeContext(task=task, workspace=tmp_path, final_response=ref.get("final", ""), catalog=ModelCatalog.load()))
    detail = [(c["id"], c["met"], c["evidence"]) for r in rs for c in r.details.get("criteria", []) if not c["met"]]
    assert passed, f"reference fails live judge: {detail}"
