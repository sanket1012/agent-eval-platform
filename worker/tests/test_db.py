"""Queue tests against a real Postgres (skipped unless DATABASE_URL is set; run via scripts/test-db.sh).
Each test session creates its OWN throwaway database and applies the migrations to it. Running against the dev database was
flaky: the live worker polls the same `trials` table and sometimes claimed the test's rows."""
import json
import os
import threading
import time
import uuid

import pytest

psycopg = pytest.importorskip("psycopg")
from evalworker import db
from evalworker.executor import Outcome

DSN = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not DSN, reason="needs DATABASE_URL")


MIGRATIONS = os.environ.get("MIGRATIONS_DIR", os.path.join(os.path.dirname(__file__), "..", "..", "db", "migrations"))


@pytest.fixture(scope="session")
def test_dsn():
    from urllib.parse import urlsplit, urlunsplit
    name = f"evals_test_{uuid.uuid4().hex[:8]}"
    admin = psycopg.connect(DSN, autocommit=True)
    admin.execute(f'CREATE DATABASE "{name}"')
    u = urlsplit(DSN)
    dsn = urlunsplit(u._replace(path="/" + name))
    c = psycopg.connect(dsn, autocommit=True)
    for f in sorted(os.listdir(MIGRATIONS)):
        if f.endswith(".sql"):
            c.execute(open(os.path.join(MIGRATIONS, f)).read())
    c.close()
    yield dsn
    admin.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
    admin.close()


@pytest.fixture
def conn(test_dsn):
    c = db.connect(test_dsn)
    yield c
    c.close()


def seed(conn, n_trials=1, max_attempts=3, cancelled=False):
    h = uuid.uuid4().hex[:12]
    conn.execute("INSERT INTO task_versions (hash, task_id, spec) VALUES (%s,%s,%s)", (f"t{h}", "t", json.dumps({"id": "t", "prompt": "p"})))
    conn.execute("INSERT INTO config_versions (hash, name, version, spec) VALUES (%s,%s,1,%s)", (f"c{h}", f"cfg{h}", json.dumps({"name": "c", "harness": "minimal", "model": "m"})))
    eid = conn.execute("INSERT INTO experiments (name, n_trials, cancelled) VALUES ('e', %s, %s) RETURNING id", (n_trials, cancelled)).fetchone()["id"]
    for i in range(n_trials):
        conn.execute("INSERT INTO trials (experiment_id, task_hash, task_id, config_hash, trial_index, max_attempts) VALUES (%s,%s,'t',%s,%s,%s)", (eid, f"t{h}", f"c{h}", i, max_attempts))
    return eid


def status(conn, eid):
    return {r["status"]: r["n"] for r in conn.execute("SELECT status, count(*) n FROM trials WHERE experiment_id=%s GROUP BY 1", (eid,)).fetchall()}


def test_concurrent_workers_never_claim_the_same_trial(conn, test_dsn):
    eid = seed(conn, n_trials=40)
    claimed, lock = [], threading.Lock()

    def work(i):
        c = db.connect(test_dsn)
        while (t := db.claim_trial(c, f"w{i}")) is not None:
            if str(t["experiment_id"]) == str(eid):
                with lock:
                    claimed.append(str(t["id"]))
        c.close()
    ts = [threading.Thread(target=work, args=(i,)) for i in range(6)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert len(claimed) == 40 and len(set(claimed)) == 40


def test_done_persists_result_and_trace(conn):
    eid = seed(conn)
    t = db.claim_trial(conn, "w1")
    assert t["attempts"] == 1 and t["task"]["id"] == "t" and t["config"]["harness"] == "minimal"
    o = Outcome("done", outcome="completed", score=1.0, passed=True, usage={"cost_usd": 0.001}, events=[{"seq": 0, "kind": "user_message"}], messages=[], meta={})
    assert db.finish_trial(conn, t, "w1", o) == "done"
    r = conn.execute("SELECT * FROM trials WHERE id=%s", (t["id"],)).fetchone()
    assert r["status"] == "done" and r["passed"] is True and r["usage"]["cost_usd"] == 0.001
    assert conn.execute("SELECT events FROM trial_traces WHERE trial_id=%s", (t["id"],)).fetchone()["events"][0]["kind"] == "user_message"


def test_retry_uses_backoff_then_errors_when_attempts_exhausted(conn):
    eid = seed(conn, max_attempts=2)
    t = db.claim_trial(conn, "w1")
    assert db.finish_trial(conn, t, "w1", Outcome("retry", error_class="provider_transient", error_message="429")) == "pending"
    assert db.claim_trial(conn, "w1") is None                       # backoff: not claimable immediately
    conn.execute("UPDATE trials SET available_at = now() WHERE experiment_id=%s", (eid,))
    t2 = db.claim_trial(conn, "w1")
    assert t2["attempts"] == 2
    assert db.finish_trial(conn, t2, "w1", Outcome("retry", error_class="provider_transient", error_message="429")) == "error"
    r = conn.execute("SELECT status, passed, score, attempt_log FROM trials WHERE id=%s", (t["id"],)).fetchone()
    assert r["status"] == "error" and r["passed"] is None and r["score"] is None and len(r["attempt_log"]) == 2


def test_fatal_error_is_not_retried(conn):
    seed(conn)
    t = db.claim_trial(conn, "w1")
    assert db.finish_trial(conn, t, "w1", Outcome("error", error_class="auth_or_billing", error_message="401")) == "error"


def test_crashed_worker_lease_expires_and_trial_is_reclaimed(conn):
    eid = seed(conn, max_attempts=3)
    t = db.claim_trial(conn, "dead-worker", lease_s=1)
    time.sleep(1.5)
    t2 = db.claim_trial(conn, "w2")
    assert str(t2["id"]) == str(t["id"]) and t2["attempts"] == 2
    # the dead worker comes back late and must not overwrite the new owner's trial
    assert db.finish_trial(conn, t, "dead-worker", Outcome("done", outcome="completed", score=0.0, passed=False)) == "lease_lost"
    assert conn.execute("SELECT status FROM trials WHERE id=%s", (t["id"],)).fetchone()["status"] == "running"


def test_lease_expiry_with_no_attempts_left_becomes_error(conn):
    eid = seed(conn, max_attempts=1)
    db.claim_trial(conn, "dead", lease_s=1)
    time.sleep(1.5)
    assert db.claim_trial(conn, "w2") is None
    assert status(conn, eid) == {"error": 1}


def test_cancelled_experiments_are_skipped(conn):
    eid = seed(conn, n_trials=3, cancelled=True)
    while (t := db.claim_trial(conn, "w1")) is not None:     # drain everything claimable
        assert str(t["experiment_id"]) != str(eid)
    assert status(conn, eid) == {"pending": 3}


def test_heartbeat_extends_only_own_lease(conn):
    seed(conn)
    t = db.claim_trial(conn, "w1", lease_s=5)
    assert db.heartbeat(conn, t["id"], "w1", lease_s=60) is True
    assert db.heartbeat(conn, t["id"], "someone-else") is False
