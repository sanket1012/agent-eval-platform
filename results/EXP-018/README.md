# EXP-018: secondary study, exported evidence

Report: [`docs/EXPERIMENT_REPORT.md`](../../docs/EXPERIMENT_REPORT.md) (sections 13 to 17). Files as in [`../EXP-015/README.md`](../EXP-015/README.md); traces are the trials selected by `scripts/select_traces.py`.

```
python3 scripts/make_results.py EXP-018 hermes-haiku-base results/EXP-018
python3 scripts/select_traces.py results/EXP-018 hermes-haiku-base hermes-llama8b-base
```
