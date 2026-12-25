# Application tour: narration script

Timecodes match the video. Read each line while the screen does what the second column says.


## 1 · Home

| Time | Narration |
|---|---|
| 00:03–00:22 | This is the Agent Evals platform. It answers one question: did an agent get better, worse, or stay the same when you changed something, and how sure are we? The Home page is the map: tasks, configs, run, verdict. |
| 00:22–00:41 | The four steps: write tasks with a pass or fail grader, define configs as a harness plus a model plus settings, run the same tasks under each config, then read the verdict with evidence for every task. |
| 00:41–01:00 | Below is what gets evaluated. A task goes to an agent, which makes tool calls and gives a final answer. We measure at three levels: the component, the trajectory, and the task outcome, plus efficiency and reliability across repeated trials. |
| 01:00–01:16 | Each level opens a fixed sample of what its results look like. This one is the evaluator itself: the judge model that grades free-text answers, checked against forty-seven labelled cases. |

## 2 · Dashboard

| Time | Narration |
|---|---|
| 01:16–01:30 | The Dashboard is live status: how many experiments exist, what is running now, what finished recently, and what needs attention, such as infrastructure errors that were excluded from scoring. |

## 3 · Experiments

| Time | Narration |
|---|---|
| 01:30–01:46 | Experiments lists every run with its status, configs, number of trials and cost. Each one is a fixed comparison that can be reopened, exported as JSON or CSV, and compared again later. |

## 4 · New experiment

| Time | Narration |
|---|---|
| 01:46–02:03 | To start an experiment you give it a title and a hypothesis, written before the results exist, then pick how many trials per task. Repeated trials are how we separate real change from luck. |
| 02:03–02:21 | Then choose the configs to compare and the tasks to run. As you choose, the estimated cost updates, with the formula behind it, so you know what a run will cost before you launch it. |
| 02:21–02:35 | Tasks can be all of them or a hand-picked subset, grouped by category. Launching creates every trial up front, so a run can be cancelled, resumed, or audited. |

## 5 · Configs

| Time | Narration |
|---|---|
| 02:35–02:52 | Configs are a harness, a model and settings such as memory, skills and temperature. They are immutable: change anything and you get a new version, so an old result always points at exactly what ran. |
| 02:52–03:11 | Create config is a short form: name, harness, model with its price, and settings. The Delete button lets you pick configs to remove, but any version that an experiment used is marked in use and cannot be deleted. |

## 6 · Tasks

| Time | Narration |
|---|---|
| 03:11–03:32 | Tasks are the unit of evaluation. Each has a prompt, seed files and graders: deterministic ones like exact match, pytest or JSON equality, and an LLM judge where only a human-like reading will do. You can search and filter by category. |
| 03:32–03:45 | Opening a task shows its prompt, its mock tools if it has any, and its graders. Tasks are content-hashed and versioned the same way configs are. |
| 03:45–04:01 | Add task opens a structured form with the YAML beside it. Required fields are marked, sections fold away, and the form and the YAML stay in sync, so you can work in either. |

## 7 · An experiment, in brief

| Time | Narration |
|---|---|
| 04:01–04:19 | Every experiment has the same tabs. Results gives pass rates with intervals; Compare gives the paired verdict against a reference; Cost and speed sit beside quality; Diagnosis explains failures; Trials lets you open any single run. |
| 04:19–04:29 | Compare is the core: paired per-task differences, an interval, and a verdict of better, worse or within noise. |
| 04:29–04:37 | Cost and speed show dollars, latency, tokens and steps per trial next to the pass rate. |
| 04:37–04:45 | Diagnosis classifies every failure by cause, so a drop in score comes with a reason. |
| 04:45–05:01 | That is the platform. The next video builds an experiment from scratch: a new task, a new config, a live run of two hundred trials, and a full walkthrough of the analysis. |

Total length: 05:03