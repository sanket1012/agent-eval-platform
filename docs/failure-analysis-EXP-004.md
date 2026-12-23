# Failure analysis: EXP-004 Memory & skills on vs off: clean run (reported result)

435 scored trials. A failure = not passed, or ended by a limit.

| config | cause | trials | tasks (examples) |
|---|---|---:|---|
| hermes-haiku-base@v1 | missing_capability | 6 | changelog-entry x5, user-prefs x1 |
| hermes-haiku-base@v1 | missing_capability [disclosed] | 34 | remember-report-header x5, staging-db x5, updated-convention x5, commit-message x5 ... |
| hermes-haiku-base@v1 | resource_limit:timeout | 1 | expr-eval x1 |
| hermes-haiku-ms@v1 | context_misapplied | 1 | user-prefs x1 |
| minimal-haiku-base@v1 | missing_capability | 8 | changelog-entry x5, commit-message x2, remember-report-header x1 |
| minimal-haiku-base@v1 | missing_capability [disclosed] | 31 | staging-db x5, updated-convention x5, user-prefs x5, release-procedure x5 ... |
| minimal-haiku-base@v1 | resource_limit:step_limit | 1 | report-header x1 |

## Contamination check (passes on a memory/skill task under a config with that feature OFF)

None: no trial passed a memory/skill task without the feature enabled.
