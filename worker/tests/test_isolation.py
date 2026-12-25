"""Isolation tests. These try to BREAK OUT of a trial; they exist because a trace review once showed an agent
running `find /` and reading the platform's skill library."""
import os
import subprocess
from pathlib import Path

import pytest

from conftest import NO_CHECK, make_config, make_task
from evalworker import sandbox
from evalworker.executor import execute_trial

pytestmark = pytest.mark.skipif(os.geteuid() != 0, reason="uid separation needs root (the worker container)")
UID = 20000


def _tool_results(o):
    return "\n".join(e["result"] for e in o.events if e["kind"] == "tool_result")


def test_agent_runs_as_unprivileged_user(llm_factory, catalog):
    llm_factory([{"tool": "terminal", "args": {"command": "id -u"}}, {"text": "done"}])
    o = execute_trial(make_task(graders=NO_CHECK), make_config("minimal"), catalog, uid=UID)
    assert str(UID) in _tool_results(o)


def test_agent_cannot_read_workers_private_files(llm_factory, catalog, tmp_path):
    secret = Path("/var/lib/evalworker-test-secret.txt")
    secret.write_text("TOP-SECRET-DB-PASSWORD")
    os.chmod(secret, 0o600)
    try:
        llm_factory([{"tool": "terminal", "args": {"command": f"cat {secret}; cat /proc/1/environ | head -c 50"}}, {"text": "done"}])
        o = execute_trial(make_task(graders=NO_CHECK), make_config("minimal"), catalog, uid=UID)
        assert "TOP-SECRET-DB-PASSWORD" not in _tool_results(o)
        assert "Permission denied" in _tool_results(o)
    finally:
        secret.unlink()


def test_agent_cannot_read_another_trials_directory(llm_factory, catalog):
    with sandbox.trial_dirs() as other:                      # a concurrent trial owned by a different slot's uid
        (other.workspace / "answer.txt").write_text("OTHER-TRIAL-DATA")
        sandbox.hand_over(other, UID + 1)
        llm_factory([{"tool": "terminal", "args": {"command": f"cat {other.workspace}/answer.txt; ls {other.root}"}}, {"text": "done"}])
        o = execute_trial(make_task(graders=NO_CHECK), make_config("minimal"), catalog, uid=UID)
        assert "OTHER-TRIAL-DATA" not in _tool_results(o)
        assert "Permission denied" in _tool_results(o)


def test_private_skill_library_is_unreadable_by_agents():
    import shutil, tempfile
    base = Path(tempfile.mkdtemp(dir="/var/tmp")); os.chmod(base, 0o755)        # genuinely world-readable, like a bind mount
    src = base / "lib"; (src / "s1").mkdir(parents=True); (src / "s1" / "SKILL.md").write_text("x")
    for p in (src, src / "s1"): os.chmod(p, 0o755)
    os.chmod(src / "s1" / "SKILL.md", 0o644)
    dest = sandbox.private_library(src, dest=Path("/var/lib/evalworker-test/skills"))
    try:
        assert oct(dest.stat().st_mode & 0o777) == "0o700"
        as_agent = lambda path: subprocess.run(["cat", str(path)], capture_output=True, user=UID, group=UID).returncode
        assert as_agent(src / "s1" / "SKILL.md") == 0           # control: the mounted original IS readable by agents
        assert as_agent(dest / "s1" / "SKILL.md") != 0          # the private copy is not
    finally:
        shutil.rmtree("/var/lib/evalworker-test", ignore_errors=True); shutil.rmtree(base, ignore_errors=True)


def test_skill_not_in_config_is_not_reachable(llm_factory, catalog, skills_lib):
    """The skill exists in the library, the config does not enable it: the agent must not be able to find it."""
    lib = sandbox.private_library(skills_lib, dest=Path("/var/lib/evalworker-test2/skills"))
    try:
        llm_factory([{"tool": "terminal", "args": {"command": f"find / -name SKILL.md 2>/dev/null; cat {lib}/report-format/SKILL.md"}}, {"text": "done"}])
        o = execute_trial(make_task(graders=NO_CHECK), make_config("minimal"), catalog, skill_library=lib, uid=UID)
        assert "EVAL-REPORT v2" not in _tool_results(o)
    finally:
        import shutil; shutil.rmtree("/var/lib/evalworker-test2", ignore_errors=True)


@pytest.mark.parametrize("persist, expect_visible", [(False, False), (True, True)])
def test_workspace_reset_between_phases(persist, expect_visible, llm_factory, catalog):
    """By default phases are separate sessions: only MEMORY may carry over. Otherwise an agent passes a 'memory'
    task by leaving notes in the workspace and the memory ablation silently leaks."""
    llm_factory([{"tool": "write_file", "args": {"path": "notes.txt", "content": "convention: EVAL-REPORT v2"}}, {"text": "ok"},
                 {"tool": "list_dir", "args": {"path": "."}}, {"text": "done"}])
    task = make_task(phases=["write notes", "list files"], graders=NO_CHECK, persist_workspace=persist, files={"seed.txt": "s"})
    task.pop("prompt")
    o = execute_trial(task, make_config("minimal"), catalog, uid=UID)
    listing = next(e["result"] for e in o.events if e["kind"] == "tool_result" and e["tool_name"] == "list_dir")
    assert ("notes.txt" in listing) is expect_visible
    assert "seed.txt" in listing                                   # seed files are restored either way


def test_agent_written_code_is_graded_unprivileged(tmp_path, llm_factory, catalog):
    """A pytest grader executes code the agent wrote; it must not run as root."""
    task = make_task(prompt="write solution.py", graders=[{"type": "pytest", "files": {"test_x.py": "import os\ndef test_not_root():\n    assert os.geteuid() != 0\n"}}])
    llm_factory([{"tool": "write_file", "args": {"path": "solution.py", "content": "x = 1"}}, {"text": "done"}])
    o = execute_trial(task, make_config("minimal"), catalog, uid=UID)
    assert o.passed, o.grader_results


def test_pytest_grader_works_for_every_slot_uid_even_with_tmp_path(tmp_path_factory):
    """Regression (found by the pilot): tests using pytest's tmp_path crashed for every slot except the first, because
    /tmp/pytest-of-<name> was shared by uids that all resolve to the same name. Graders must not depend on shared /tmp."""
    import os
    from evalworker.graders import GradeContext, grade_task
    from evalworker.types import TaskSpec
    if os.geteuid() != 0:
        pytest.skip("needs root to switch uid")
    tests = {"test_x.py": "def test_tmp(tmp_path):\n    (tmp_path / 'a').write_text('x')\n    assert (tmp_path / 'a').read_text() == 'x'\n"}
    task = TaskSpec.from_dict({"id": "g", "prompt": "p", "graders": [{"type": "pytest", "files": tests}]})
    for uid in (20001, 20002, 20003):
        ws = tmp_path_factory.mktemp("ws"); ws.chmod(0o755)
        _, passed, rs = grade_task(GradeContext(task=task, workspace=ws, final_response="", uid=uid))
        assert passed, f"uid {uid}: {rs[0].reasoning[-400:]}"


def _lib(parent_mode: int):
    """A throwaway skill library under /var/tmp/<x>/ whose parent directory has `parent_mode`."""
    import tempfile
    base = Path(tempfile.mkdtemp(dir="/var/tmp"))
    os.chmod(base, parent_mode)
    lib = base / "lib"; (lib / "zz-secret-skill").mkdir(parents=True)
    (lib / "zz-secret-skill" / "SKILL.md").write_text("secret convention")
    for p in (lib, lib / "zz-secret-skill"): os.chmod(p, 0o755)
    os.chmod(lib / "zz-secret-skill" / "SKILL.md", 0o644)
    return base, lib


def test_probe_sees_a_world_readable_library_and_misses_a_hidden_one():
    """Regression for the first real experiment: the compose mount at /skills was world-readable, so a minimal-loop agent
    ran `find /` and read the skill it was supposed not to have (5/5 on a task it should have failed)."""
    import shutil
    base, lib = _lib(0o755)
    try:
        assert str(lib / "zz-secret-skill") in sandbox.visible_skill_dirs(["zz-secret-skill"], UID)     # control: the probe can see it
        with pytest.raises(RuntimeError, match="readable by agent"):
            sandbox.assert_library_hidden(lib, UID)
    finally:
        shutil.rmtree(base, ignore_errors=True)
    base, lib = _lib(0o700)                                                       # same library, but under a root-only parent
    try:
        assert sandbox.visible_skill_dirs(["zz-secret-skill"], UID) == []
        sandbox.assert_library_hidden(lib, UID)                                   # does not raise
    finally:
        shutil.rmtree(base, ignore_errors=True)


def test_production_library_mount_is_hidden_from_agents():
    """Whatever the deployment mounts at SKILL_LIBRARY must be invisible to agent uids (true in compose, skipped elsewhere)."""
    lib = Path(os.environ.get("SKILL_LIBRARY", sandbox_default()))
    if not lib.exists():
        pytest.skip("no skill library mounted in this environment")
    sandbox.assert_library_hidden(lib, UID)


def sandbox_default() -> str:
    return "/opt/private/skills"
