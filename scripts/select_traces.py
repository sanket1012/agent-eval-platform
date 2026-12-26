#!/usr/bin/env python3
"""Apply the trace-selection rule of docs/EXPERIMENT_REPORT.md section 3 mechanically.

  python3 scripts/select_traces.py results/EXP-015 minimal-haiku-base hermes-haiku-base

Rule 1  largest paired divergence: the task with the largest absolute difference in pass rate (ties: larger absolute difference in mean score, then
        alphabetical). Show the lowest-index failing trial of the arm that did worse, and the same index in the other arm.
Rule 2  a failure both arms share: the task with the lowest pooled pass rate if below 50% (a task already used is skipped); trial 0 of each arm.
Rule 3  largest tool-usage contrast: the task with the largest absolute difference in mean tool calls per trial (tasks already used are skipped; no case
        if the difference is 0); trial 0 of each arm.
Only finished (status = done) trials are scored; an infrastructure error is never a 'failure' for rule 1.
"""
import csv, collections, json, sys

d, ctrl, trt = sys.argv[1], sys.argv[2], sys.argv[3]
rows = list(csv.DictReader(open(f"{d}/results.csv")))
arm = lambda r: r["config"].split("@")[0]
cell = collections.defaultdict(list)
for r in rows:
    cell[(r["task_id"], arm(r))].append(r)
tasks = sorted({r["task_id"] for r in rows})
def stats(t, a):
    sc = [r for r in cell[(t, a)] if r["status"] == "done"]
    n = len(sc)
    return dict(n=n, pr=(sum(r["passed"] == "true" for r in sc) / n) if n else None,
                ms=(sum(float(r["score"] or 0) for r in sc) / n) if n else None,
                calls=(sum(float(r["tool_calls"] or 0) for r in sc) / n) if n else None)
S = {t: (stats(t, ctrl), stats(t, trt)) for t in tasks}
ok = [t for t in tasks if S[t][0]["n"] and S[t][1]["n"]]
byidx = lambda t, a, i: next((r for r in cell[(t, a)] if int(r["trial_index"]) == i), None)
ref = lambda r: None if r is None else dict(trial_id=r["trial_id"], arm=arm(r), index=int(r["trial_index"]), status=r["status"], passed=r["passed"], score=r["score"])
out, used = {}, set()

# rule 1
t1 = sorted(ok, key=lambda t: (-abs(S[t][1]["pr"] - S[t][0]["pr"]), -abs(S[t][1]["ms"] - S[t][0]["ms"]), t))[0]
c, x = S[t1]
if abs(x["pr"] - c["pr"]) > 0:
    worse = ctrl if (c["pr"], c["ms"]) < (x["pr"], x["ms"]) else trt
    other = trt if worse == ctrl else ctrl
    fails = sorted((r for r in cell[(t1, worse)] if r["status"] == "done" and r["passed"] != "true"), key=lambda r: int(r["trial_index"]))
    if fails:
        i = int(fails[0]["trial_index"]); out["rule1"] = dict(task=t1, worse_arm=worse, trials=[ref(fails[0]), ref(byidx(t1, other, i))]); used.add(t1)
if "rule1" not in out: out["rule1"] = "no case: no task differs in pass rate"

# rule 2
pooled = lambda t: sum(r["passed"] == "true" for a in (ctrl, trt) for r in cell[(t, a)] if r["status"] == "done") / max(1, S[t][0]["n"] + S[t][1]["n"])
cand = [t for t in sorted(ok, key=lambda t: (pooled(t), t)) if t not in used and pooled(t) < 0.5]
if cand:
    t2 = cand[0]; out["rule2"] = dict(task=t2, pooled_pass_rate=round(pooled(t2), 3), trials=[ref(byidx(t2, ctrl, 0)), ref(byidx(t2, trt, 0))]); used.add(t2)
else: out["rule2"] = "no case: no unused task has a pooled pass rate below 50%"

# rule 3
tool = [t for t in ok if (S[t][0]["calls"] or 0) + (S[t][1]["calls"] or 0) > 0 and t not in used]
tool.sort(key=lambda t: (-abs(S[t][1]["calls"] - S[t][0]["calls"]), t))
if tool and abs(S[tool[0]][1]["calls"] - S[tool[0]][0]["calls"]) > 0:
    t3 = tool[0]; out["rule3"] = dict(task=t3, mean_calls={ctrl: round(S[t3][0]["calls"], 2), trt: round(S[t3][1]["calls"], 2)}, trials=[ref(byidx(t3, ctrl, 0)), ref(byidx(t3, trt, 0))])
else: out["rule3"] = "no case: no unused tool task differs in mean tool calls per trial"
print(json.dumps(out, indent=1))
