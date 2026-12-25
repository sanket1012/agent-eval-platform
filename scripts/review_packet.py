#!/usr/bin/env python3
"""Human review packet for the LLM judge, and the agreement report once the owner has labelled it.

  python3 scripts/review_packet.py make  <experiment-id|EXP-nnn> [--n 12] [--seed 1234] [--out judge_validation/human_review]
  python3 scripts/review_packet.py score <labels.csv> [--out judge_validation/human_review]

make  : draws judged trials with a seeded, stratified rule (judge-pass and judge-fail cells of every judged task, round robin) and writes
        review_packet.md        what the judge saw: task prompt(s), the tool results, the agent's reply, the criteria. NO judge verdicts.
        labels_template.csv     one row per case and criterion, `human_met` left empty for the owner to fill with yes/no
        _judge_predictions_do_not_open_until_labelled.json   the judge's verdicts, kept apart so the labelling is independent
score : compares the owner's labels with the judge's verdicts: per criterion and per case agreement, Cohen's kappa, every disagreement.
Standard library only. Nothing is invented: if labels are missing the score command says so and stops.
"""
import csv, json, random, sys, urllib.request
from pathlib import Path

API = "http://localhost:3000"
argv = sys.argv[1:]
opt = lambda name, default: argv[argv.index(name) + 1] if name in argv else default
out = Path(opt("--out", "judge_validation/human_review"))
get = lambda p: json.load(urllib.request.urlopen(API + p))
PRED = out / "_judge_predictions_do_not_open_until_labelled.json"


def make(which):
    n, seed = int(opt("--n", 12)), int(opt("--seed", 1234))
    exp = next(e for e in get("/experiments") if e["id"] == which or f"EXP-{e['seq']:03d}" == which.upper())
    rows = get(f"/experiments/{exp['id']}/export?format=json")
    judged = []
    for r in rows:
        j = next((g for g in (r["grader_results"] or []) if g["grader"] == "llm_judge" and not g["details"].get("skipped") and g["details"].get("criteria")), None)
        if r["status"] == "done" and j:
            judged.append((r, j))
    cells = {}
    for r, j in judged:
        cells.setdefault((r["task_id"], "judge_pass" if j["passed"] else "judge_fail"), []).append((r, j))
    rng = random.Random(seed)
    for k in cells:
        cells[k].sort(key=lambda x: x[0]["trial_id"]); rng.shuffle(cells[k])
    order = sorted(cells); chosen = []
    while len(chosen) < n and any(cells.values()):
        for k in order:
            if cells[k] and len(chosen) < n:
                chosen.append((k, *cells[k].pop()))
    rng.shuffle(chosen)       # the order does not reveal the judge's verdict
    md = [f"# Judge review packet: {exp['name']} (EXP-{exp['seq']:03d})", "",
          "For each case decide, **independently and without looking at any judge output**, whether each criterion is met by the agent's reply, using only what is shown here "
          "(the task, the tool results the agent received, and its reply). Write `yes` or `no` in `labels_template.csv` (column `human_met`). Use the criterion text as written; "
          "note in `notes` anything that made it hard. Do not open the `_judge_predictions...json` file until the labels are saved.", "",
          f"Draw: {len(chosen)} cases, seed {seed}, stratified over judged task x judge verdict (round robin), shuffled. Source: {len(judged)} judged trials.", ""]
    labels, preds = [], {}
    for i, ((task, verdict), r, j) in enumerate(chosen, 1):
        cid = f"R{i:02d}"
        t = get(f"/trials/{r['trial_id']}")
        spec = t["task"]
        prompts = spec.get("phases") or [spec.get("prompt", "")]
        events = t.get("events") or []
        tools = []
        for e in events:
            if e["kind"] == "tool_call": tools.append(f"- call `{e['tool_name']}` {json.dumps(e.get('arguments'))}")
            if e["kind"] == "tool_result": tools.append(f"  result: {str(e.get('result'))[:500]}")
        md += [f"## {cid}  ·  task `{task}`", "", "**Task prompt" + ("s (one conversation)" if len(prompts) > 1 else "") + ":**", ""] + [f"> {p}" for p in prompts]
        md += ["", "**Tool results the agent received:**", ""] + (tools or ["(no tool calls)"]) + ["", "**The agent's reply (what is judged):**", "", "> " + j["details"]["submission"].replace("\n", "\n> "), "", "**Criteria:**", ""]
        preds[cid] = {"trial_id": r["trial_id"], "task_id": task, "judge_model": j["details"].get("judge_model"), "judge_passed": j["passed"], "criteria": {}}
        for c in j["details"]["criteria"]:
            md.append(f"- `{c['id']}`{' (required)' if c.get('required') else ''}: {c['text']}")
            labels.append([cid, c["id"], c["text"], "", ""])
            preds[cid]["criteria"][c["id"]] = {"met": bool(c["met"]), "required": bool(c.get("required")), "evidence": c.get("evidence")}
        md.append("")
    out.mkdir(parents=True, exist_ok=True)
    (out / "review_packet.md").write_text("\n".join(md) + "\n")
    with open(out / "labels_template.csv", "w", newline="") as f:
        w = csv.writer(f); w.writerow(["case", "criterion", "criterion_text", "human_met", "notes"]); w.writerows(labels)
    PRED.write_text(json.dumps(preds, indent=1) + "\n")
    print(f"wrote {len(chosen)} cases ({len(labels)} criterion labels) to {out}/")


def kappa(pairs):
    n = len(pairs); po = sum(a == b for a, b in pairs) / n
    pa, pb = sum(a for a, _ in pairs) / n, sum(b for _, b in pairs) / n
    pe = pa * pb + (1 - pa) * (1 - pb)
    return None if pe == 1 else (po - pe) / (1 - pe)


def score(path):
    preds = json.loads(PRED.read_text())
    rows = list(csv.DictReader(open(path)))
    labelled = [r for r in rows if r["human_met"].strip().lower() in ("yes", "no")]
    if len(labelled) < len(rows):
        sys.exit(f"{len(rows) - len(labelled)} of {len(rows)} criteria are still unlabelled in {path}: labels are pending, no agreement is computed.")
    human = {(r["case"], r["criterion"]): r["human_met"].strip().lower() == "yes" for r in rows}
    notes = {(r["case"], r["criterion"]): r["notes"] for r in rows}
    crit = [(human[(c, k)], v["met"]) for c, p in preds.items() for k, v in p["criteria"].items()]
    cases = []
    for c, p in preds.items():
        req = [k for k, v in p["criteria"].items() if v["required"]]
        cases.append((all(human[(c, k)] for k in req), p["judge_passed"]))
    dis = [(c, k, human[(c, k)], v["met"], v["evidence"], notes[(c, k)]) for c, p in preds.items() for k, v in p["criteria"].items() if human[(c, k)] != v["met"]]
    lines = ["# Judge vs human labels", "", f"- criteria labelled: {len(crit)}; agreement {sum(a == b for a, b in crit)}/{len(crit)} = {sum(a == b for a, b in crit) / len(crit):.0%}; Cohen's kappa {kappa(crit)}",
             f"- cases (all required criteria met): {len(cases)}; agreement {sum(a == b for a, b in cases)}/{len(cases)}; kappa {kappa(cases)}",
             f"- disagreements: {len(dis)}", ""]
    for c, k, h, j, ev, note in dis:
        lines += [f"- **{c} / {k}**: human {'met' if h else 'not met'}, judge {'met' if j else 'not met'}. Judge evidence: {ev!r}. Human note: {note or '(none)'}"]
    (out / "agreement_report.md").write_text("\n".join(lines) + "\n"); print("\n".join(lines))


if argv and argv[0] == "make": make(argv[1])
elif argv and argv[0] == "score": score(argv[1])
else: sys.exit(__doc__)
