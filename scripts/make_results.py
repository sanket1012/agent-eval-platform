#!/usr/bin/env python3
"""Write the reproducible evidence folder for one experiment: results/<name>/{manifest.json, summary.json, results.csv, per_task.csv}.

    python3 scripts/make_results.py <experiment-id-or-EXP-number> <control-config-name> <out-dir> [--api http://localhost:3000]

Everything comes from the running platform (its API and database) plus the repository (git commit, price catalog, Dockerfile pins, the
judge prompt text). Nothing is typed in by hand. Standard library only.
"""
import csv, hashlib, json, re, statistics, subprocess, sys, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
args = [a for a in sys.argv[1:] if not a.startswith("--")]
API = (sys.argv[sys.argv.index("--api") + 1] if "--api" in sys.argv else "http://localhost:3000")
if len(args) < 3:
    sys.exit(__doc__)
which, control_name, out = args[0], args[1], Path(args[2])


def get(path, raw=False):
    body = urllib.request.urlopen(API + path).read().decode()
    return body if raw else json.loads(body)


def sh(cmd):
    return subprocess.run(cmd, shell=True, cwd=ROOT, capture_output=True, text=True).stdout.strip()


exps = get("/experiments")
exp = next((e for e in exps if e["id"] == which or f"EXP-{e['seq']:03d}" == which.upper()), None)
if not exp:
    sys.exit(f"experiment {which!r} not found")
eid = exp["id"]
detail = get(f"/experiments/{eid}")
rows = get(f"/experiments/{eid}/export?format=json")
cfg_by_hash = {c["hash"]: c for c in get("/configs")}
hashes = [c["config_hash"] for c in detail["configs"]]
control = next((h for h in hashes if cfg_by_hash[h]["name"] == control_name), None)
if control is None:
    sys.exit(f"control config {control_name!r} is not in this experiment: {[cfg_by_hash[h]['name'] for h in hashes]}")
analysis = get(f"/experiments/{eid}/analysis?baseline={control}")

# ---- as-run configs and the fields on which they differ -------------------------------------------------------------------------
specs = {h: {k: v for k, v in cfg_by_hash[h]["spec"].items() if k != "version"} for h in hashes}
flat = lambda d, p="": {f"{p}{k}": v for k, x in d.items() for f, v in (flat(x, f"{p}{k}.").items() if isinstance(x, dict) else {f"{p}{k}": x}.items())}
fl = {h: flat(s) for h, s in specs.items()}
keys = sorted(set().union(*[set(f) for f in fl.values()]))
differing = {k: {cfg_by_hash[h]["name"]: fl[h].get(k) for h in hashes} for k in keys if len({json.dumps(fl[h].get(k)) for h in hashes}) > 1}

# ---- tasks ------------------------------------------------------------------------------------------------------------------------
task_hash = {r["task_id"]: r["task_hash"] for r in rows}
tasks = []
for tid in sorted(task_hash):
    t = get(f"/tasks/{tid}")
    s = t["spec"]
    tasks.append({"id": tid, "hash_used_by_trials": task_hash[tid], "hash_now_latest": t["hash"], "category": s.get("category"), "difficulty": s.get("difficulty"),
                  "phases": len(s.get("phases") or []) or 1, "session": s.get("session", "separate"), "mock_tools": [x["name"] for x in s.get("tools") or []],
                  "graders": [g["type"] for g in s["graders"]], "limits": s.get("limits")})

# ---- judge, pricing, environment ----------------------------------------------------------------------------------------------------
judge_src = (ROOT / "worker/evalworker/graders/llm_judge.py").read_text()
_code = "import hashlib,json; from evalworker.graders import llm_judge as j; print(json.dumps({n: hashlib.sha256(getattr(j, n).encode()).hexdigest()[:16] for n in ('SYSTEM_PROMPT', 'SYSTEM_PROMPT_EXTENDED')}))"
prompts = json.loads(sh(f'docker compose exec -T worker /opt/hermes/.venv/bin/python -c "{_code}"') or "{}")   # the prompt text as the running worker has it
default_judge = re.search(r'DEFAULT_JUDGE\w*\s*=\s*"([^"]+)"', judge_src)
models_yaml = (ROOT / "config/models.yaml").read_text()
def price(model_id):
    m = re.search(rf"^  {re.escape(model_id)}:\s*(?:#.*)?\n((?:    .*\n)+)", models_yaml, re.M)
    return m.group(1).strip().replace("\n    ", "; ") if m else "not found in config/models.yaml"
used_models = sorted({s["model"] for s in specs.values()} | ({default_judge.group(1)} if default_judge else {"google/gemini-2.5-flash-lite"}))
dockerfile = (ROOT / "worker/Dockerfile").read_text()
status_counts = {}
for r in rows:
    status_counts[r["status"]] = status_counts.get(r["status"], 0) + 1
dirty = sh("git status --porcelain | grep -v '^??' | awk '{print $2}'").splitlines()
started = sh("true")
manifest = {
    "experiment": {k: exp[k] for k in ("id", "seq", "name", "hypothesis", "n_trials", "created_at")} | {"code": f"EXP-{exp['seq']:03d}"},
    "design": {"configs": len(hashes), "tasks": len(tasks), "trials_per_task_per_config": exp["n_trials"], "planned_trials": len(hashes) * len(tasks) * exp["n_trials"],
               "rows_in_export": len(rows), "status_counts": status_counts, "trials_with_more_than_one_attempt": sum(1 for r in rows if (r["attempts"] or 1) > 1),
               "max_attempts_per_trial": detail.get("max_attempts", "see trials.max_attempts (default 3)")},
    "control_config": cfg_by_hash[control]["name"] + f"@v{cfg_by_hash[control]['version']}",
    "configs_as_run": {cfg_by_hash[h]["name"] + f"@v{cfg_by_hash[h]['version']}": {"hash": h, "spec": specs[h]} for h in hashes},
    "fields_that_differ_between_configs": differing,
    "tasks": tasks,
    "analysis_method": analysis["method"],
    "judge": {"model_default": default_judge.group(1) if default_judge else None, "prompt_sha256_16": prompts,
              "note": "the judge prompt text is a code constant; it is pinned here by hash and by the git commit, not stored per trial"},
    "pricing_per_million_tokens (config/models.yaml at this commit)": {m: price(m) for m in used_models},
    "code": {"git_commit": sh("git rev-parse HEAD"), "git_branch": sh("git rev-parse --abbrev-ref HEAD"), "tracked_files_modified_at_export": dirty,
             "hermes_image_pin": next((l.strip() for l in dockerfile.splitlines() if l.startswith("FROM")), None)},
    "not_recorded_per_trial": ["git commit", "Hermes image digest", "price catalog", "judge prompt text (pinned by hash here)"],
}
out.mkdir(parents=True, exist_ok=True)
(out / "manifest.json").write_text(json.dumps(manifest, indent=2, default=str) + "\n")
(out / "summary.json").write_text(json.dumps(analysis, indent=2) + "\n")

# ---- trial-level CSV (the platform's own export, unchanged) -------------------------------------------------------------------------
(out / "results.csv").write_text(get(f"/experiments/{eid}/export?format=csv", raw=True))

# ---- per task x config table, recomputed from the export rows -------------------------------------------------------------------------
cells = {}
for r in rows:
    cells.setdefault((r["task_id"], r["config"]), []).append(r)
names = sorted({r["config"] for r in rows})
with open(out / "per_task.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["task_id"] + [f"{n}:{m}" for n in names for m in ("trials", "scored", "infra_errors", "pass_rate", "mean_score")])
    for tid in sorted(task_hash):
        line = [tid]
        for n in names:
            c = cells.get((tid, n), [])
            done = [r for r in c if r["status"] == "done"]
            line += [len(c), len(done), sum(1 for r in c if r["status"] == "error"),
                     round(sum(1 for r in done if r["passed"]) / len(done), 4) if done else "n/a", round(statistics.fmean(r["score"] for r in done), 4) if done else "n/a"]
        w.writerow(line)
print(f"wrote {out}/manifest.json summary.json results.csv per_task.csv for {manifest['experiment']['code']} ({len(rows)} trials, control {manifest['control_config']})")
