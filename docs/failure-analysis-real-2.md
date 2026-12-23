# Failure analysis: real-2 (clean rerun after skill-library fix): memory+skills on vs off (Hermes, Haiku 5.5), Hermes vs minimal loop

435 scored trials. A failure = not passed, or ended by a limit.

| config | cause | trials | tasks (examples) |
|---|---|---:|---|
| hermes-haiku-base@v1 | missing_capability | 6 | skill-changelog-entry x5, memory-user-prefs x1 |
| hermes-haiku-base@v1 | missing_capability [disclosed] | 34 | memory-report-header x5, memory-staging-db x5, memory-updated-convention x5, skill-commit-message x5 ... |
| hermes-haiku-base@v1 | resource_limit:timeout | 1 | code-expr-eval x1 |
| hermes-haiku-ms@v1 | context_misapplied | 1 | memory-user-prefs x1 |
| minimal-haiku-base@v1 | missing_capability | 8 | skill-changelog-entry x5, skill-commit-message x2, memory-report-header x1 |
| minimal-haiku-base@v1 | missing_capability [disclosed] | 31 | memory-staging-db x5, memory-updated-convention x5, memory-user-prefs x5, skill-release-procedure x5 ... |
| minimal-haiku-base@v1 | resource_limit:step_limit | 1 | skill-report-header x1 |

## Contamination check (passes on a memory/skill task under a config with that feature OFF)

None: no trial passed a memory/skill task without the feature enabled.
