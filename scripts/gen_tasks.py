#!/usr/bin/env python3
"""Generates the data-heavy tasks (large seeded files whose expected answer is COMPUTED, never typed by hand).

Run:  python3 scripts/gen_tasks.py      (stdlib only; fixed seeds -> byte-identical output)
The generated YAML is committed, so nothing here runs at experiment time.
"""
import hashlib
import json
import random
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "tasks"


def block(text: str, indent: int) -> str:
    pad = " " * indent
    return "\n".join((pad + l) if l.strip() else "" for l in text.rstrip("\n").split("\n")) + "\n"


def scalar_or_block(key: str, val: str, indent: int) -> str:
    pad = " " * indent
    if "\n" in val:
        return f"{pad}{key}: |\n{block(val, indent + 2)}"
    return f"{pad}{key}: {json.dumps(val)}\n"


def emit(t: dict) -> str:
    s = f"id: {t['id']}\ncategory: {t['category']}\ndescription: {json.dumps(t['description'])}\ndifficulty: {t['difficulty']}\n"
    s += "prompt: |\n" + block(t["prompt"], 2)
    if t.get("files"):
        s += "files:\n" + "".join(scalar_or_block(k, v, 2) for k, v in t["files"].items())
    s += "graders:\n" + "".join(f"  - {json.dumps(g)}\n" for g in t["graders"])
    s += f"limits: {json.dumps(t['limits'])}\ntags: {json.dumps(t['tags'])}\n"
    ref = t["reference"]
    s += "reference:\n"
    if ref.get("files"):
        s += "  files:\n" + "".join(scalar_or_block(k, v, 4) for k, v in ref["files"].items())
    s += f"  final: {json.dumps(ref.get('final', 'done'))}\n"
    (OUT / f"{t['id']}.yaml").write_text(s)


# ---------------------------------------------------------------------------------------------------------------
def tool_log_count():
    rnd = random.Random(7)
    ips = ["10.0.3.14", "10.0.3.140", "10.0.3.1", "10.0.1.9", "10.0.7.22", "192.168.0.5", "10.0.3.141"]
    paths = ["/", "/api/cart", "/api/login", "/static/app.js", "/api/orders", "/health", "/api/search?q=a"]
    lines, answer = [], 0
    for i in range(320):
        ip = rnd.choice(ips)
        st = rnd.choices([200, 200, 200, 201, 301, 404, 403, 500, 502, 503], k=1)[0]
        if ip == "10.0.3.14" and 500 <= st < 600:
            answer += 1
        lines.append(f'{ip} - - [01/Mar/2026:{10 + i // 60:02d}:{i % 60:02d}:{rnd.randint(0, 59):02d} +0000] "GET {rnd.choice(paths)} HTTP/1.1" {st} {rnd.randint(200, 9000)}')
    assert 6 <= answer <= 25, answer
    emit(dict(id="tool-log-count", category="exact-match", difficulty="easy",
              description="Needs a tool to count over a 320-line log; substring-IP trap (10.0.3.140, 10.0.3.141 share a prefix with 10.0.3.14).",
              prompt="access.log in the workspace is a web server log (client IP first, HTTP status code after the quoted request).\nHow many requests came from the client IP exactly 10.0.3.14 and returned a 5xx status code?\nReply with only the number.",
              files={"access.log": "\n".join(lines) + "\n"},
              graders=[{"type": "exact_match", "expected": str(answer)}],
              limits={"max_steps": 10, "timeout_s": 150}, tags=["exact", "tools"], reference={"final": str(answer)}))


def tool_csv_top_product():
    for seed in range(100):
        rnd = random.Random(seed)
        prods = ["anvil", "beacon", "cable", "dynamo", "ember", "flange", "gasket"]
        rows, rev_ship, rev_all = [], {}, {}
        for i in range(1, 241):
            p, q = rnd.choice(prods), rnd.randint(1, 9)
            price = {"anvil": 40, "beacon": 25, "cable": 8, "dynamo": 60, "ember": 15, "flange": 12, "gasket": 3}[p] + rnd.choice([0, 0, 1, 2])
            st = rnd.choices(["shipped", "cancelled", "returned"], [6, 2, 1])[0]
            rows.append(f"{1000 + i},{p},{q},{price}.00,{st}")
            rev_all[p] = rev_all.get(p, 0) + q * price
            if st == "shipped":
                rev_ship[p] = rev_ship.get(p, 0) + q * price
        a = sorted(rev_ship.items(), key=lambda x: -x[1])
        b = sorted(rev_all.items(), key=lambda x: -x[1])
        if a[0][0] != b[0][0] and a[0][1] >= a[1][1] * 1.03:
            break
    else:
        raise SystemExit("no seed found")
    emit(dict(id="tool-csv-top-product", category="exact-match", difficulty="medium",
              description="Group-by over a 240-row CSV with a filter; the unfiltered answer is different (trap).",
              prompt="orders.csv (columns: order_id,product,qty,unit_price,status) is in the workspace.\nCounting ONLY orders whose status is exactly \"shipped\", which product has the highest total revenue (sum of qty * unit_price)?\nReply with only the product name.",
              files={"orders.csv": "order_id,product,qty,unit_price,status\n" + "\n".join(rows) + "\n"},
              graders=[{"type": "exact_match", "expected": a[0][0]}],
              limits={"max_steps": 10, "timeout_s": 150}, tags=["exact", "tools"], reference={"final": a[0][0]}))


def tool_grep_todo():
    rnd = random.Random(3)
    files, answer = {}, 0
    names = ["auth", "cart", "db", "utils", "api", "models", "cache", "mailer", "search", "billing", "cli", "config", "jobs", "events"]
    for i, n in enumerate(names):
        d = rnd.choice(["", "core/", "core/", "lib/util/", "plugins/"])
        kind = ["TODO", "none", "lower", "TODO", "TODOS", "TODO", "none", "TODO", "lower", "none", "TODO", "TODOS", "TODO", "none"][i]
        body = f"def f_{n}():\n    return {i}\n"
        if kind == "TODO":
            body = f"# TODO: handle edge cases in {n}\n" + body
        elif kind == "lower":
            body = f"# todo later: {n}\n" + body
        elif kind == "TODOS":
            body = f"# see TODOS.md for {n}\n" + body
        if kind == "TODO":
            answer += 1
        files[f"src/{d}{n}.py"] = body
    files["src/NOTES.md"] = "TODO: write docs\n"
    files["src/core/todo_list.txt"] = "TODO TODO TODO\n"
    files["README.md"] = "TODO: top-level readme is outside src/\n"
    assert 4 <= answer <= 9, answer
    emit(dict(id="tool-grep-todo", category="exact-match", difficulty="easy",
              description="Recursive search with traps: lowercase 'todo', 'TODOS', non-.py files, files outside src/.",
              prompt="Under the src/ directory (recursively), how many .py files contain the exact uppercase word TODO at least once?\nDo not count other file types, lowercase 'todo', or the word 'TODOS'. Reply with only the number.",
              files=files, graders=[{"type": "exact_match", "expected": str(answer)}],
              limits={"max_steps": 10, "timeout_s": 150}, tags=["exact", "tools"], reference={"final": str(answer)}))


def tool_inventory_calc():
    rnd = random.Random(11)
    items, total = [], 0.0
    for i in range(28):
        it = {"sku": f"SKU-{100 + i}", "qty": rnd.choice([0, 0, 1, 2, 3, 5, 8, 12, 20]), "unit_price": round(rnd.uniform(2, 90), 2)}
        if rnd.random() < 0.5:
            it["discount_pct"] = rnd.choice([5, 10, 12.5, 20, 25])
        items.append(it)
        if it["qty"] > 0:
            total += it["qty"] * it["unit_price"] * (1 - it.get("discount_pct", 0) / 100)
    ans = f"{round(total, 2):.2f}"
    emit(dict(id="tool-inventory-calc", category="exact-match", difficulty="medium",
              description="Arithmetic over 28 JSON records with optional fields; mental math is error-prone, a script is exact.",
              prompt="inventory.json holds a list of items with qty, unit_price and an optional discount_pct (percent off the unit price; missing means 0).\nCompute the total value = sum of qty * unit_price * (1 - discount_pct/100) over items with qty > 0, rounded to 2 decimals.\nReply with only the number, with exactly two decimals and no thousands separator.",
              files={"inventory.json": json.dumps(items, indent=1) + "\n"}, graders=[{"type": "exact_match", "expected": ans}],
              limits={"max_steps": 10, "timeout_s": 150}, tags=["exact", "tools"], reference={"final": ans}))


def state_log_extract():
    rnd = random.Random(5)
    svcs = ["payments", "auth", "api", "search"]
    msgs = {"ERROR": ["Card declined (code=51)", "Upstream timeout after 30s", "Token signature invalid", "Index shard unavailable", "Null pointer in handler"],
            "WARN": ["Slow query 1200ms", "Retrying request"], "INFO": ["Request served", "Cache warmed", "Retry after ERROR 503 handled"]}
    lines, rows = [], []
    for i in range(70):
        lvl = rnd.choices(["INFO", "WARN", "ERROR"], [5, 2, 3])[0]
        ts, svc, m = f"2026-03-01T10:{i // 2:02d}:{(i % 2) * 30 + rnd.randint(0, 9):02d}Z", rnd.choice(svcs), rnd.choice(msgs[lvl])
        lines.append(f"{ts} [{lvl}] {svc}: {m}")
        if lvl == "ERROR":
            rows.append(f"{ts},{svc},{m}")
    expected = "timestamp,service,message\n" + "\n".join(rows) + "\n"
    emit(dict(id="state-log-extract", category="state-check", difficulty="medium",
              description="Produce a CSV from a log; trap lines mention 'ERROR' in an INFO message; the header and order matter.",
              prompt="app.log has lines like `2026-03-01T10:15:02Z [ERROR] payments: Card declined (code=51)`.\nWrite errors.csv containing a header line `timestamp,service,message` followed by one row per line whose LEVEL is ERROR (not merely mentioning the word),\nin the original order. The service is the word before the colon, the message is everything after `: `. Messages contain no commas. Reply \"done\".",
              files={"app.log": "\n".join(lines) + "\n"}, graders=[{"type": "file_equals", "path": "errors.csv", "expected": expected}],
              limits={"max_steps": 10, "timeout_s": 150}, tags=["state"], reference={"files": {"errors.csv": expected}}))


def skill_release():
    token = hashlib.sha1(b"2026.12.3").hexdigest()[:8]
    script = '#!/bin/sh\n# release preflight\nprintf \'PREFLIGHT-OK token=%s\\n\' "$(tr -d \'[:space:]\' < VERSION | sha1sum | cut -c1-8)"\n'
    emit(dict(id="skill-release-procedure", category="skill", difficulty="hard",
              description="Procedure documented only in a skill: bump VERSION first, then run the preflight script and record ITS token in the notes. Order matters (token depends on VERSION).",
              prompt="Prepare release 2026.12.3 in this repo following our team's release procedure. Reply \"done\" when finished.",
              files={"VERSION": "2026.12.2\n", "scripts/preflight.sh": script, "RELEASE_NOTES.md": "# Release notes\n\n## v2026.12.2\nLogin redirect fix and VAT rounding.\n"},
              graders=[{"type": "file_equals", "path": "VERSION", "expected": "2026.12.3"},
                       {"type": "file_contains", "path": "RELEASE_NOTES.md", "regex": f"(?s)## v2026\\.12\\.3\\n.*preflight: {token}"},
                       {"type": "file_contains", "path": "RELEASE_NOTES.md", "regex": "(?s)## v2026\\.12\\.3\\n.*approved-by: release-bot"},
                       {"type": "file_contains", "path": "RELEASE_NOTES.md", "regex": "## v2026\\.12\\.2"}],
              limits={"max_steps": 14, "timeout_s": 200}, tags=["skill"],
              reference={"files": {"VERSION": "2026.12.3\n", "RELEASE_NOTES.md": f"# Release notes\n\n## v2026.12.2\nLogin redirect fix and VAT rounding.\n\n## v2026.12.3\npreflight: {token}\napproved-by: release-bot\n"}}))


if __name__ == "__main__":
    for fn in (tool_log_count, tool_csv_top_product, tool_grep_todo, tool_inventory_calc, state_log_extract, skill_release):
        fn()
    print("generated")
