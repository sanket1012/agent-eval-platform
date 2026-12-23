# Failure analysis: EXP-003 Memory & skills on vs off: first run (superseded, contaminated)

435 scored trials. A failure = not passed, or ended by a limit.

| config | cause | trials | tasks (examples) |
|---|---|---:|---|
| hermes-haiku-base@v1 | missing_capability | 9 | changelog-entry x5, updated-convention x2, remember-report-header x1, report-header x1 |
| hermes-haiku-base@v1 | missing_capability [disclosed] | 31 | staging-db x5, user-prefs x5, commit-message x5, release-procedure x5 ... |
| hermes-haiku-ms@v1 | context_misapplied | 3 | user-prefs x3 |
| hermes-haiku-ms@v1 | wrong_output | 1 | incident-summary x1 |
| minimal-haiku-base@v1 | missing_capability | 7 | changelog-entry x5, remember-report-header x2 |
| minimal-haiku-base@v1 | missing_capability [disclosed] | 27 | staging-db x5, updated-convention x5, user-prefs x5, release-procedure x5 ... |
| minimal-haiku-base@v1 | resource_limit:step_limit | 1 | expr-eval x1 |

## Contamination check (passes on a memory/skill task under a config with that feature OFF)

| config | task | passes | trace touched the skill library on disk |
|---|---|---:|---|
| minimal-haiku-base@v1 | commit-message | 5 | YES |
| minimal-haiku-base@v1 | report-header | 1 | YES |

Review these: either the task can be solved without the feature (task bug) or the feature leaked (isolation bug).
