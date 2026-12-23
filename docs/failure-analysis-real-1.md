# Failure analysis: real-1: memory+skills on vs off (Hermes, Haiku 5.5), Hermes vs minimal loop

435 scored trials. A failure = not passed, or ended by a limit.

| config | cause | trials | tasks (examples) |
|---|---|---:|---|
| hermes-haiku-base@v1 | missing_capability | 9 | skill-changelog-entry x5, memory-updated-convention x2, memory-report-header x1, skill-report-header x1 |
| hermes-haiku-base@v1 | missing_capability [disclosed] | 31 | memory-staging-db x5, memory-user-prefs x5, skill-commit-message x5, skill-release-procedure x5 ... |
| hermes-haiku-ms@v1 | context_misapplied | 3 | memory-user-prefs x3 |
| hermes-haiku-ms@v1 | wrong_output | 1 | judge-incident-summary x1 |
| minimal-haiku-base@v1 | missing_capability | 7 | skill-changelog-entry x5, memory-report-header x2 |
| minimal-haiku-base@v1 | missing_capability [disclosed] | 27 | memory-staging-db x5, memory-updated-convention x5, memory-user-prefs x5, skill-release-procedure x5 ... |
| minimal-haiku-base@v1 | resource_limit:step_limit | 1 | code-expr-eval x1 |

## Contamination check (passes on a memory/skill task under a config with that feature OFF)

| config | task | passes | trace touched the skill library on disk |
|---|---|---:|---|
| minimal-haiku-base@v1 | skill-commit-message | 5 | YES |
| minimal-haiku-base@v1 | skill-report-header | 1 | YES |

Review these: either the task can be solved without the feature (task bug) or the feature leaked (isolation bug).
