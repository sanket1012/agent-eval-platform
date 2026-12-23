"""CLI.  `python -m evalworker`            -> run the queue worker (default in compose)
        `python -m evalworker once --task t.yaml --config c.yaml [--show-trace]`  -> run one trial locally, no DB
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import socket
import sys
import threading
import time
import uuid
from pathlib import Path

import yaml

from .executor import execute_trial
from .sandbox import assert_library_hidden, private_library
from .models import ModelCatalog

# Under a root-only parent (see Dockerfile) so unprivileged agent uids cannot even traverse to it.
DEFAULT_LIBRARY = "/opt/private/skills"
SLOT_UID_BASE = int(os.environ.get("AGENT_UID_BASE", "20000"))

log = logging.getLogger("evalworker")


def _heartbeat_loop(dsn: str, trial_id: str, worker_id: str, stop: threading.Event) -> None:
    from . import db
    conn = db.connect(dsn)
    try:
        while not stop.wait(db.LEASE_S / 3):
            db.heartbeat(conn, trial_id, worker_id)
    finally:
        conn.close()


def worker_loop(slot: int, dsn: str, catalog: ModelCatalog, stop_all: threading.Event, skill_library: Path) -> None:
    from . import db
    worker_id = f"{socket.gethostname()}-{os.getpid()}-{slot}-{uuid.uuid4().hex[:4]}"
    base = int(os.environ.get("AGENT_UID_BASE", "20000"))
    uid = base + slot if base >= 0 and os.geteuid() == 0 else None   # one identity per slot: concurrent trials can't read each other
    conn = db.connect(dsn)
    log.info("worker %s up", worker_id)
    while not stop_all.is_set():
        trial = db.claim_trial(conn, worker_id)
        if not trial:
            stop_all.wait(2.0)
            continue
        log.info("trial %s attempt %s/%s", trial["id"], trial["attempts"], trial["max_attempts"])
        stop_hb = threading.Event()
        hb = threading.Thread(target=_heartbeat_loop, args=(dsn, str(trial["id"]), worker_id, stop_hb), daemon=True)
        hb.start()
        try:
            outcome = execute_trial(trial["task"], trial["config"], catalog, skill_library=skill_library, uid=uid)
        except Exception as exc:  # noqa: BLE001  never let one trial kill the worker
            from .executor import Outcome
            outcome = Outcome("retry", error_class="executor_exception", error_message=f"{type(exc).__name__}: {exc}")
        finally:
            stop_hb.set()
        status = db.finish_trial(conn, trial, worker_id, outcome)
        log.info("trial %s -> %s (%s)", trial["id"], status, outcome.outcome or outcome.error_class)


def cmd_once(args: argparse.Namespace, catalog: ModelCatalog) -> int:
    task = yaml.safe_load(Path(args.task).read_text())
    config = yaml.safe_load(Path(args.config).read_text())
    o = execute_trial(task, config, catalog, skill_library=Path(args.skills), keep_dirs=args.keep)
    print(json.dumps({"status": o.status, "outcome": o.outcome, "passed": o.passed, "score": o.score,
                      "error": o.error_message, "usage": o.usage, "graders": o.grader_results}, indent=2))
    if args.show_trace:
        for e in o.events:
            body = e.get("content") or e.get("arguments") or e.get("result") or ""
            print(f"[{e['seq']:>3}] p{e['phase']} {e['kind']:<17} {e.get('tool_name', '')} {str(body)[:140]!r}")
    return 0 if o.status == "done" else 1


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    p = argparse.ArgumentParser(prog="evalworker")
    sub = p.add_subparsers(dest="cmd")
    once = sub.add_parser("once")
    once.add_argument("--task", required=True)
    once.add_argument("--config", required=True)
    once.add_argument("--skills", default=os.environ.get("SKILL_LIBRARY", DEFAULT_LIBRARY))
    once.add_argument("--show-trace", action="store_true")
    once.add_argument("--keep", action="store_true")
    args = p.parse_args()
    catalog = ModelCatalog.load()
    if args.cmd == "once":
        return cmd_once(args, catalog)
    dsn = os.environ["DATABASE_URL"]
    from . import db
    from .harness import list_harnesses
    boot = db.connect(dsn)
    db.register_capabilities(boot, list_harnesses())
    boot.close()
    source = Path(os.environ.get("SKILL_LIBRARY", DEFAULT_LIBRARY))
    library = private_library(source)
    if SLOT_UID_BASE >= 0:
        assert_library_hidden(source, uid=SLOT_UID_BASE)       # raises (worker refuses to start) if agents could see any skill
    stop = threading.Event()
    threads = [threading.Thread(target=worker_loop, args=(i, dsn, catalog, stop, library), daemon=True)
               for i in range(int(os.environ.get("WORKER_CONCURRENCY", "2")))]
    for t in threads:
        t.start()
    try:
        while any(t.is_alive() for t in threads):
            time.sleep(1)
    except KeyboardInterrupt:
        stop.set()
    return 0


if __name__ == "__main__":
    sys.exit(main())
