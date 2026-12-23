#!/usr/bin/env python3
"""Why did trials fail? A rule-based classifier over the stored traces and grader results, plus a contamination check.

usage: python3 scripts/failure_analysis.py <experiment_id> [--api http://localhost:3000] [--md out.md]

Only stdlib. Categories are assigned by first matching rule, so they are mutually exclusive:

  resource_limit        the run hit step_limit / token_budget / timeout (scored as an agent failure by design)
  missing_capability    a memory/skill task, and the config has that feature switched OFF: the agent could not have known
  context_misapplied    the feature was ON and the agent used it (memory/skill events present) but the output is still wrong
  capability_unused     the feature was ON but the agent never touched memory/skills
  judge_criteria_unmet  an LLM-judge task whose rubric criteria were not all met (which ones are listed)
  wrong_code            hidden unit tests failed
  wrong_output          a state/exact-match grader failed

Sub-tag `disclosed`: the agent's final message admits it lacked the information (it behaved honestly; pass/fail does not reward that).

CONTAMINATION CHECK: a *pass* on a memory/skill task under a config with that feature OFF is suspicious (the agent should not be able
to know). Each such pass is listed, with whether its trace touched the skill library on disk. This is the check that would have caught
the EXP-003 leak automatically.
Heuristic, not ground truth: categories were validated by reading samples of each (see docs/EXPERIMENT.md).
"""
import argparse, json, re, sys, urllib.request
from collections import Counter, defaultdict

def get(api, path):
    return json.load(urllib.request.urlopen(api + path, timeout=60))

def feature_needed(task_category):
    return {"memory": "memory", "skill": "skills"}.get(task_category)

def feature_on(settings, feat):
    v = settings.get(feat)
    return bool(v) and v != []

DISCLOSE = re.compile(r"(don't|do not|didn't|did not|couldn't|could not|can't|cannot|no)\b.{0,40}\b(memory|record|convention|conventions|information|details|access|find|found)|placeholder|CHANGE_ME", re.I)

def classify(t):
    cfg, task, evs = t["config"], t["task"], t["events"] or []
    kinds = Counter(e["kind"] for e in evs)
    used_ctx = kinds["memory_read"] + kinds["memory_write"] + kinds["skill_invoked"] > 0
    feat = feature_needed(task.get("category", ""))
    on = feat and feature_on(cfg.get("settings", {}), feat)
    final = next((e["content"] for e in reversed(evs) if e["kind"] == "assistant_message"), "")
    tag = ""
    if t.get("outcome") not in (None, "completed"):
        return f"resource_limit:{t['outcome']}", tag
    if feat and not on:
        return "missing_capability", ("disclosed" if DISCLOSE.search(final) else "")
    if feat and on:
        return ("context_misapplied" if used_ctx else "capability_unused"), tag
    gr = t.get("grader_results") or []
    judge = [g for g in gr if g["grader"] == "llm_judge" and not g["passed"]]
    if judge:
        unmet = [c["id"] for c in judge[0]["details"].get("criteria", []) if not c.get("met")]
        return "judge_criteria_unmet:" + ",".join(unmet), tag
    failed = {g["grader"] for g in gr if not g["passed"]}
    return ("wrong_code" if "pytest" in failed else "wrong_output"), tag

def touched_library(t):
    return bool(re.search(r"/skills/[a-z-]+/SKILL\.md|/skills/(commit-style|report-format|changelog-entry|release-procedure)", json.dumps(t["events"] or [])))

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("experiment"); ap.add_argument("--api", default="http://localhost:3000"); ap.add_argument("--md")
    a = ap.parse_args()
    exp = get(a.api, f"/experiments/{a.experiment}")
    rows = get(a.api, f"/experiments/{a.experiment}/trials?status=done")
    category = {t["id"]: t["category"] for t in get(a.api, "/tasks")}
    fails, suspects = defaultdict(list), []
    n_by_cfg = Counter(r["config"] for r in rows)
    for r in rows:
        need = (not r["passed"]) or r["outcome"] != "completed"
        # a pass on a memory/skill task under a config lacking the feature is worth a look
        maybe_suspect = r["passed"] and category.get(r["task_id"]) in ("memory", "skill")
        if not (need or maybe_suspect):
            continue
        t = get(a.api, f"/trials/{r['id']}")
        feat = feature_needed(t["task"].get("category", ""))
        if r["passed"] and r["outcome"] == "completed":
            if feat and not feature_on(t["config"].get("settings", {}), feat):
                suspects.append((r["config"], r["task_id"], r["trial_index"], touched_library(t)))
            continue
        cat, tag = classify(t)
        fails[(r["config"], cat + (f" [{tag}]" if tag else ""))].append(f"{r['task_id']}#{r['trial_index']}")
    out = [f"# Failure analysis: EXP-{exp.get('seq', 0):03d} {exp['name']}", "", f"{len(rows)} scored trials. A failure = not passed, or ended by a limit.", "",
           "| config | cause | trials | tasks (examples) |", "|---|---|---:|---|"]
    for (cfg, cat), items in sorted(fails.items()):
        tasks = Counter(i.split("#")[0] for i in items)
        out.append(f"| {cfg} | {cat} | {len(items)} | " + ", ".join(f"{k} x{v}" for k, v in tasks.most_common(4)) + (" ..." if len(tasks) > 4 else "") + " |")
    tot = Counter()
    for (cfg, cat), items in fails.items(): tot[(cfg, cat.split(":")[0].split(" ")[0])] += len(items)
    out += ["", "## Contamination check (passes on a memory/skill task under a config with that feature OFF)", ""]
    if suspects:
        by = Counter((c, t, lib) for c, t, _, lib in suspects)
        out += ["| config | task | passes | trace touched the skill library on disk |", "|---|---|---:|---|"]
        out += [f"| {c} | {t} | {n} | {'YES' if lib else 'no'} |" for (c, t, lib), n in sorted(by.items())]
        out += ["", "Review these: either the task can be solved without the feature (task bug) or the feature leaked (isolation bug)."]
    else:
        out.append("None: no trial passed a memory/skill task without the feature enabled.")
    text = "\n".join(out)
    print(text)
    if a.md: open(a.md, "w").write(text + "\n")

if __name__ == "__main__":
    sys.exit(main())
