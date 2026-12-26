# Failure causes (the Diagnosis tab)

Why did a trial fail? A rule-based classifier reads each failed trial's stored grader results and trace and gives it **exactly one cause**, so a regression can be traced to a kind of failure and not just a lower pass rate. The rules are in [api/src/diagnosis.ts](../api/src/diagnosis.ts); the Diagnosis tab and `GET /experiments/:id/diagnosis` serve them. Nothing is stored: causes are computed on request from the stored trials, so a rule change applies to old experiments too.

**These are heuristics, not ground truth.** Every label is a reading of the evidence the platform already holds (grader details, tool calls, the final reply, how the run ended). Open the trial to confirm before acting on one.

A failure is a trial that did not pass (every required grader passed = success, whatever stopped the run). Infrastructure errors are not agent failures and are reported separately on the same tab, by who failed.

## The causes, in the order the rules run

The first rule that matches wins.

| # | Cause | The rule | Evidence it uses |
|--:|---|---|---|
| 1 | **Stuck in a loop** | The same tool call (same tool, same arguments) was made 4 or more times | tool-call events in the trace |
| 2 | **Ran out of budget** | The run ended on a step, token or time limit (and was not a loop) | the trial's `outcome` |
| 3 | **Needed memory/skills (off)** · **Used them, still wrong** · **Had them, ignored them** | A memory or skill task: the feature was off, or on and used, or on and untouched | task category, config settings, memory/skill events |
| 4 | **Gave up early** | A normal end with a short reply (600 characters or fewer) that says the agent could not or would not, after at most two tool calls | the final reply, the tool-call count |
| 5 | **Wrong tool arguments** | The `tool_trace` check failed, the right tool was called, and the arguments were rejected by the tool's schema or never matched what the check expects; or, with no `tool_trace` check, the agent's **last** tool call had arguments that were not valid JSON (it never recovered) | `tool_trace` details, `_unparseable` arguments in the trace |
| 6 | **Wrong tool** | The `tool_trace` check failed for any other reason: an expected tool never called, a forbidden tool called, calls out of order, too many unnecessary calls. A forbidden call wins over an argument miss in the same trial | `tool_trace` details |
| 7 | **Graders disagree** | The LLM judge **passed** the trial but a deterministic output check (file, value, state, tests) **failed** | the trial's grader results |
| 8 | **Judge: criteria not met** | The judge failed it; the unmet criteria are listed | judge details |
| 9 | **Hidden tests failed** | A `pytest` grader failed | grader results |
| 10 | **Output did not match** | Any other deterministic grader failed; "missing" means the required file, value or state was absent | grader results |

The five categories the assignment names are **wrong tool** (6), **hallucinated tool arguments** (5), **gave up early** (4), **loop or step exhaustion** (1 and 2) and **grader disagreement** (7).

## Why the order is what it is

- A **loop** or a **limit** explains everything after it: a run that spun until it was cut off has no useful tool or output story.
- **Memory and skills** come before the tool causes because on those tasks the question is whether the feature was on and used.
- **Giving up** comes before the tool causes: a run that refused without calling the tool is a refusal, not "an expected tool was never called".
- **Tool causes** come before the graders' verdicts because a bad trajectory is the more specific explanation of a failed output.

## Deliberate choices and limits

- **Grader disagreement is one direction only.** A judge pass next to a failed deterministic check means two graders contradict each other about the same answer, and one of them is wrong. The other direction (judge fails, deterministic checks pass) is **not** called a disagreement: the judge looks at things the checks cannot see (groundedness, tone, completeness), so that is reported as "criteria not met". A failed `tool_trace` next to a passing judge is also not a disagreement: one grades the trajectory and the other the reply. The judge's own reliability is measured separately ([judge-validation.md](judge-validation.md)).
- **"Hallucinated arguments" means the evidence the platform has**: arguments that failed the tool's schema, were not valid JSON, or never matched what a `tool_trace` check requires. It cannot tell a hallucinated value from a wrong but plausible one.
- **"Gave up" is wording, not intent.** It looks for refusal phrases in a short reply after at most two tool calls. A refusal buried in a long answer is not counted, and an agent that stops without saying anything is not either.
- **A loop is a count of identical calls**, not a reading of the agent's plan. Four is the default (`LOOP_REPEATS`). Fewer repeats can still be a loop and some repeats are legitimate polling.
- **Checked by reading samples, not by a measured precision.** On the stored experiments (EXP-013 is the richest: 21 loops, 34 wrong-tool and 6 gave-up trials; wrong arguments and a grader disagreement each appear in an older experiment) I read a sample of each label against its trial. The loops were real (one task repeated the same call 34 times); the forbidden-call and refusal examples were right. Two review findings changed the rules: a forbidden call now outranks an argument miss in the same trial, and unparseable arguments count only when the agent's last call was still broken, because in two of three early examples the agent recovered and failed for another reason. There is no labelled set behind these rules, unlike the judge.
- **One cause per trial.** A trial that both looped and called a forbidden tool is a loop. The detail line and the trial page show the rest. Unparseable arguments are not enough on their own: a model that fixes its call and then writes wrong code failed for the code, not the call.

[`scripts/failure_analysis.py`](../scripts/failure_analysis.py) is the older stand-alone version (7 categories, used for the EXP-003 and EXP-004 analyses); the product classifier supersedes it.
