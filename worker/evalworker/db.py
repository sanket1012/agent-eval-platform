"""Postgres-backed trial queue. No separate broker: `FOR UPDATE SKIP LOCKED` gives safe concurrent claiming,
leases give crash recovery, and the queue state lives next to the results it produces (one source of truth)."""
from __future__ import annotations

import json
import random
from typing import Any

import psycopg
from psycopg.rows import dict_row

from .executor import Outcome

LEASE_S = 120
BACKOFF_BASE_S = 5


def connect(dsn: str) -> psycopg.Connection:
    return psycopg.connect(dsn, row_factory=dict_row, autocommit=True)


def reap_expired(conn: psycopg.Connection) -> int:
    """Trials whose worker died. Out of attempts -> error; otherwise they become claimable again."""
    with conn.cursor() as cur:
        cur.execute("""UPDATE trials SET status='error', error_class='lease_expired',
                         error_message='worker lost and attempts exhausted', finished_at=now()
                       WHERE status='running' AND lease_expires_at < now() AND attempts >= max_attempts""")
        n = cur.rowcount
        cur.execute("""UPDATE trials SET status='pending', worker_id=NULL, lease_expires_at=NULL,
                         attempt_log = attempt_log || jsonb_build_array(jsonb_build_object('error_class','lease_expired','attempt',attempts))
                       WHERE status='running' AND lease_expires_at < now() AND attempts < max_attempts""")
        return n + cur.rowcount


def claim_trial(conn: psycopg.Connection, worker_id: str, lease_s: int = LEASE_S) -> dict[str, Any] | None:
    reap_expired(conn)
    with conn.cursor() as cur:
        cur.execute("""
            UPDATE trials t SET status='running', worker_id=%(w)s, attempts=t.attempts+1,
                   lease_expires_at = now() + make_interval(secs => %(l)s), started_at = COALESCE(t.started_at, now())
            WHERE t.id = (
                SELECT t2.id FROM trials t2 JOIN experiments e ON e.id = t2.experiment_id
                WHERE t2.status='pending' AND t2.available_at <= now() AND NOT e.cancelled
                ORDER BY t2.available_at, t2.trial_index   -- trial_index first: every config/task gets early trials
                FOR UPDATE OF t2 SKIP LOCKED LIMIT 1)
            RETURNING t.id, t.attempts, t.max_attempts, t.task_hash, t.config_hash, t.experiment_id""",
                    {"w": worker_id, "l": lease_s})
        row = cur.fetchone()
        if not row:
            return None
        cur.execute("SELECT spec FROM task_versions WHERE hash=%s", (row["task_hash"],))
        row["task"] = cur.fetchone()["spec"]
        cur.execute("SELECT spec FROM config_versions WHERE hash=%s", (row["config_hash"],))
        row["config"] = cur.fetchone()["spec"]
        return row


def heartbeat(conn: psycopg.Connection, trial_id: str, worker_id: str, lease_s: int = LEASE_S) -> bool:
    with conn.cursor() as cur:
        cur.execute("""UPDATE trials SET lease_expires_at = now() + make_interval(secs => %s)
                       WHERE id=%s AND worker_id=%s AND status='running'""", (lease_s, trial_id, worker_id))
        return cur.rowcount == 1


def finish_trial(conn: psycopg.Connection, trial: dict[str, Any], worker_id: str, o: Outcome) -> str:
    """Persist an attempt's outcome. Returns the resulting trial status."""
    tid, attempts, max_attempts = trial["id"], trial["attempts"], trial["max_attempts"]
    with conn.transaction(), conn.cursor() as cur:
        if o.status == "done":
            cur.execute("""UPDATE trials SET status='done', outcome=%s, error_message=%s, score=%s, passed=%s, grader_results=%s,
                             usage=%s, finished_at=now(), lease_expires_at=NULL
                           WHERE id=%s AND worker_id=%s AND status='running'""",
                        (o.outcome, o.error_message, o.score, o.passed, json.dumps(o.grader_results), json.dumps(o.usage), tid, worker_id))
            if cur.rowcount != 1:   # our lease was lost and someone else owns the trial: do not clobber it
                return "lease_lost"
            cur.execute("""INSERT INTO trial_traces (trial_id, events, messages, harness_meta) VALUES (%s,%s,%s,%s)
                           ON CONFLICT (trial_id) DO UPDATE SET events=EXCLUDED.events, messages=EXCLUDED.messages, harness_meta=EXCLUDED.harness_meta""",
                        (tid, json.dumps(o.events), json.dumps(o.messages), json.dumps(o.meta)))
            return "done"
        entry = json.dumps([{"attempt": attempts, "error_class": o.error_class, "error_message": (o.error_message or "")[:1500]}])
        if o.status == "retry" and attempts < max_attempts:
            delay = max(BACKOFF_BASE_S * (2 ** (attempts - 1)) * random.uniform(0.8, 1.2), min(o.retry_after_s or 0.0, 300.0))
            cur.execute("""UPDATE trials SET status='pending', worker_id=NULL, lease_expires_at=NULL,
                             available_at = now() + make_interval(secs => %s), attempt_log = attempt_log || %s::jsonb
                           WHERE id=%s AND worker_id=%s""", (delay, entry, tid, worker_id))
            return "pending"
        cur.execute("""UPDATE trials SET status='error', error_class=%s, error_message=%s, finished_at=now(), lease_expires_at=NULL,
                         attempt_log = attempt_log || %s::jsonb WHERE id=%s AND worker_id=%s""",
                    (o.error_class, o.error_message, entry, tid, worker_id))
        return "error"


def register_capabilities(conn: psycopg.Connection, harnesses: list[str]) -> None:
    with conn.cursor() as cur:
        for h in harnesses:
            cur.execute("""INSERT INTO worker_registry (kind, name) VALUES ('harness', %s)
                           ON CONFLICT (kind, name) DO UPDATE SET seen_at = now()""", (h,))
