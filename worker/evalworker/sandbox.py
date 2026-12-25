"""Per-trial isolation: fresh directories, scrubbed environment, process-group kill on timeout.

Isolation model (stated honestly in the design doc). Each trial gets:
  * its own workspace + harness home under a fresh 0700 temp root, chowned to a per-slot unprivileged uid, so
    one trial cannot read another's files and no agent can read the worker's private files (skill library,
    DB credentials in /proc/<worker>/environ, grader tests);
  * its own process group (killed wholesale on timeout) and a minimal environment (no API keys).
It is NOT a hardened security boundary: same kernel, same container, network open. Untrusted tasks should only be
run inside the worker container, which is what compose does. A leak found by inspecting a trace (an agent running
`find /` and reading the skill library) is what motivated the uid separation; see docs/design.
"""
from __future__ import annotations

import hashlib
import os
import sys
import shutil
import signal
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from .harness import TrialDirs
from .types import ConfigSpec, TaskSpec

# Only these variables reach the agent process. API keys are deliberately absent: they are handed to the
# runner through a file that is deleted on read, so the agent's terminal tool cannot `env | grep KEY`.
_ENV_ALLOWLIST = ("PATH", "LANG", "LC_ALL", "TZ")


class UnsafePath(ValueError):
    """A path that leaves the sandbox (for a grader: usually a symlink the agent made, which is the agent's doing)."""


def safe_join(base: Path, rel: str) -> Path:
    p = (base / rel).resolve()
    if base.resolve() != p and base.resolve() not in p.parents:
        raise UnsafePath(f"path escapes sandbox: {rel!r}")
    return p


@contextmanager
def trial_dirs(keep: bool = False) -> Iterator[TrialDirs]:
    root = Path(tempfile.mkdtemp(prefix="trial_"))
    d = TrialDirs(root=root, workspace=root / "workspace", home=root / "home", out=root / "out")
    for p in (d.workspace, d.home, d.out, d.memory_dir, d.skills_dir, root / "tmp"):
        p.mkdir(parents=True, exist_ok=True)
    try:
        yield d
    finally:
        if not keep:
            shutil.rmtree(root, ignore_errors=True)


def seed_workspace(dirs: TrialDirs, task: TaskSpec) -> None:
    for rel, content in task.files.items():
        target = safe_join(dirs.workspace, rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)


# What may survive in the harness home between phases. Everything else (Hermes' logs/agent.log, which records each prompt, and
# its state.db session history) would let an agent read an earlier session with memory OFF, so it is deleted.
HOME_KEEP = frozenset({"memories", "skills", "config.yaml"})


def scrub_home(dirs: TrialDirs) -> None:
    """Between phases, drop session history from the harness home so that ONLY memory (and installed skills) carries over."""
    for p in dirs.home.iterdir():
        if p.name in HOME_KEEP:
            continue
        shutil.rmtree(p, ignore_errors=True) if p.is_dir() and not p.is_symlink() else p.unlink(missing_ok=True)


def reset_workspace(dirs: TrialDirs, task: TaskSpec, uid: int | None = None) -> None:
    """Fresh workspace for the next phase. Keeps harness home (memory, skills) so ONLY memory carries over;
    otherwise an agent can 'remember' by leaving notes in the workspace and a memory ablation silently leaks."""
    shutil.rmtree(dirs.workspace, ignore_errors=True)
    dirs.workspace.mkdir(parents=True)
    seed_workspace(dirs, task)
    hand_over(dirs, uid)


def hand_over(dirs: TrialDirs, uid: int | None) -> None:
    """Give the trial's tree to the unprivileged agent uid (only possible when running as root)."""
    if uid is None or os.geteuid() != 0:
        return
    os.chmod(dirs.root, 0o700)
    for dirpath, dirnames, filenames in os.walk(dirs.root):
        for n in [dirpath, *[os.path.join(dirpath, x) for x in dirnames + filenames]]:
            os.chown(n, uid, uid, follow_symlinks=False)


def private_library(src: Path, dest: Path = Path("/var/lib/evalworker/skills")) -> Path:
    """Copy the skill library somewhere only root can read. The mounted copy is world-readable, and an agent that
    runs `find /` would otherwise discover skills the config did not enable."""
    if os.geteuid() != 0:
        return src
    if dest.exists():
        shutil.rmtree(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(src, dest)
    for p in [dest, *dest.rglob("*")]:
        os.chmod(p, 0o700 if p.is_dir() else 0o600)
    os.chmod(dest.parent, 0o700)
    return dest


_PROBE = r"""
import json, os, sys
names, root = set(json.loads(sys.argv[1])), sys.argv[2]
skip = {"/proc", "/sys", "/dev"}
found = []
for d, dirs, files in os.walk(root):                      # unreadable directories are skipped silently, exactly as for the agent
    dirs[:] = [x for x in dirs if os.path.join(d, x) not in skip]
    if os.path.basename(d) in names and "SKILL.md" in files:
        found.append(d)
print(json.dumps(found))
"""


def visible_skill_dirs(names: list[str], uid: int, root: str = "/") -> list[str]:
    """Walk the filesystem AS the unprivileged agent uid and return every directory named like one of our skills that
    holds a SKILL.md. This is the question an agent answers when it runs `find /`: "what can I see?". Empty is the only
    acceptable answer at startup."""
    import json
    import subprocess
    r = subprocess.run([sys.executable, "-c", _PROBE, json.dumps(names), root], capture_output=True, text=True, timeout=300,
                       user=uid, group=uid, extra_groups=[], env={"PATH": os.environ.get("PATH", "")})
    if r.returncode != 0:
        raise RuntimeError(f"skill visibility probe failed: {r.stderr.strip()[:300]}")
    return json.loads(r.stdout)


def assert_library_hidden(library_src: Path, uid: int, root: str = "/") -> None:
    """Fail closed: refuse to run trials if any copy of a skill (the mounted source, the private copy, a stray backup)
    is readable by the agent. Config `skills: false` must mean the agent cannot get the skills at all, otherwise the
    ablation silently leaks. A first experiment was contaminated this way: the compose mount at /skills was
    world-readable although a private copy existed."""
    if os.geteuid() != 0:
        return                                           # without uid separation there is nothing to verify
    names = [q.name for q in library_src.iterdir() if (q / "SKILL.md").exists()]
    seen = visible_skill_dirs(names, uid, root)
    if seen:
        raise RuntimeError(f"skill library is readable by agent uid {uid} at {seen}. Mount it under a root-only directory "
                           f"(see docker-compose.yml) so agents cannot discover skills their config did not enable.")


def popen_identity(uid: int | None) -> dict:
    """Popen kwargs that drop to an unprivileged uid (no-op unless root)."""
    if uid is None or os.geteuid() != 0:
        return {}
    return {"user": uid, "group": uid, "extra_groups": []}


def install_skills(dirs: TrialDirs, config: ConfigSpec, library: Path) -> list[str]:
    """Install skills into this trial's home. config `skills` is: false/absent -> none; true -> the whole library;
    a list of names -> just those."""
    want = config.get("skills", False)
    if want is True:
        names = sorted(p.name for p in library.iterdir() if (p / "SKILL.md").exists())
    elif isinstance(want, list):
        names = want
    elif not want:
        names = []
    else:
        raise ValueError(f"settings.skills must be true, false or a list of skill names, got {want!r}")
    installed = []
    for name in names:
        src = library / name
        if not (src / "SKILL.md").exists():
            raise ValueError(f"skill {name!r} not found in {library}")
        shutil.copytree(src, dirs.skills_dir / name)
        installed.append(name)
    return installed


def skills_digest(dirs: TrialDirs) -> str | None:
    """Fingerprint of the exact skill text this trial's agent could read (None when no skills were installed).

    A config stores only `skills: true` or a list of names, not the skill text, so editing a skill would silently change
    results under the same config hash. Recording this digest per trial makes that visible: two trials are only comparable
    if their digests match."""
    files = sorted(p for p in dirs.skills_dir.rglob("*") if p.is_file()) if dirs.skills_dir.exists() else []
    if not files:
        return None
    h = hashlib.sha256()
    for p in files:
        h.update(str(p.relative_to(dirs.skills_dir)).encode() + b"\0" + p.read_bytes() + b"\0")
    return h.hexdigest()[:16]


def scrubbed_env(dirs: TrialDirs, extra: dict[str, str] | None = None) -> dict[str, str]:
    env = {k: os.environ[k] for k in _ENV_ALLOWLIST if k in os.environ}
    env.update({
        "HOME": str(dirs.home),
        "HERMES_HOME": str(dirs.home),
        "TERMINAL_CWD": str(dirs.workspace),
        "HERMES_WRITE_SAFE_ROOT": str(dirs.workspace),
        "TMPDIR": str(dirs.root / "tmp"),
    })
    (dirs.root / "tmp").mkdir(exist_ok=True)
    env.update(extra or {})
    return env


def run_isolated(cmd: list[str], *, env: dict[str, str], cwd: Path, timeout_s: float,
                 stdin_data: str | None = None, uid: int | None = None) -> tuple[int | None, str, str, bool]:
    """Run cmd in its own process group. Returns (returncode, stdout, stderr, timed_out).
    On timeout the whole group is killed so no agent subprocess survives into the next trial."""
    proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=subprocess.PIPE if stdin_data else subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True,
                            **popen_identity(uid))
    try:
        out, err = proc.communicate(stdin_data, timeout=timeout_s)
        return proc.returncode, out, err, False
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        out, err = proc.communicate()
        return None, out or "", err or "", True
