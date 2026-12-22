#!/usr/bin/env python3
"""Choose N (trials per task per config) from pilot data.

    python3 scripts/pilot_n.py pilot.csv  [--target 0.10] [--budget-n 10]

The primary statistic is the paired difference of mean pass rates between two configs, averaged over tasks:
    D_hat = mean_t ( k_tA/N - k_tB/N )
Its variance has two parts, estimated from the pilot:
    Var(D_hat) = Var_t(delta_t)/T  +  mean_t[ p_tA(1-p_tA) + p_tB(1-p_tB) ] / (N*T)
        task heterogeneity (does NOT shrink with N)        trial noise (shrinks as 1/N)
so beyond some N, extra trials buy almost nothing and only more TASKS help. We report, for each N, the expected 95% CI
half-width and the minimum detectable effect at 80% power (2.8 x SE), and the N where trial noise falls below the
heterogeneity term ("diminishing returns").
p(1-p) from n_pilot trials is estimated unbiasedly as  phat(1-phat) * n/(n-1).
Stdlib only.
"""
import argparse
import csv
import math
from collections import defaultdict


def load(path):
    cell = defaultdict(list)                       # (config, task) -> [passed...]
    for r in csv.DictReader(open(path)):
        if r["status"] == "done":
            cell[(r["config"], r["task_id"])].append(r["passed"] == "true")
    return cell


def decompose(cell, a, b, smooth=False):
    tasks = sorted({t for (c, t) in cell if c == a} & {t for (c, t) in cell if c == b})
    deltas, noise = [], []
    for t in tasks:
        xa, xb = cell[(a, t)], cell[(b, t)]
        pa, pb = sum(xa) / len(xa), sum(xb) / len(xb)
        deltas.append(pa - pb)
        if smooth:      # Jeffreys: a 3/3 cell is not proof of p=1 (p=0.85 shows 3/3 about 61% of the time) -> conservative noise
            qa, qb = (sum(xa) + .5) / (len(xa) + 1), (sum(xb) + .5) / (len(xb) + 1)
            va, vb = qa * (1 - qa), qb * (1 - qb)
        else:
            va = pa * (1 - pa) * len(xa) / (len(xa) - 1) if len(xa) > 1 else 0.25
            vb = pb * (1 - pb) * len(xb) / (len(xb) - 1) if len(xb) > 1 else 0.25
        noise.append(va + vb)
    T = len(tasks)
    mean_d = sum(deltas) / T
    var_delta = sum((d - mean_d) ** 2 for d in deltas) / (T - 1)
    # var of observed deltas already contains trial noise/n_pilot; remove it to get the TRUE heterogeneity
    n_pilot = sum(len(cell[(a, t)]) for t in tasks) / T
    het = max(var_delta - sum(noise) / T / n_pilot, 0.0)     # (the same subtraction is used with the smoothed noise)
    return {"T": T, "mean_delta": mean_d, "heterogeneity_var": het, "noise_var": sum(noise) / T}


def table(d, n_max, target):
    rows, knee = [], None
    for n in range(1, n_max + 1):
        v_het, v_noise = d["heterogeneity_var"] / d["T"], d["noise_var"] / (n * d["T"])
        se = math.sqrt(v_het + v_noise)
        rows.append((n, 1.96 * se, 2.8 * se, v_noise / (v_het + v_noise) if (v_het + v_noise) else 0))
        if knee is None and v_noise <= v_het:
            knee = n
    return rows, knee


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("csv")
    ap.add_argument("--target", type=float, default=0.10, help="effect size we want to be able to detect (pass-rate difference)")
    ap.add_argument("--max-n", type=int, default=10)
    ap.add_argument("--smooth", action="store_true", help="conservative (Jeffreys-smoothed) trial-noise estimate")
    ap.add_argument("--pairs", nargs="*", help="a,b config-name pairs, e.g. hermes-haiku-ms@v1,hermes-haiku-base@v1")
    a = ap.parse_args()
    cell = load(a.csv)
    configs = sorted({c for c, _ in cell})
    pairs = [tuple(p.split(",")) for p in a.pairs] if a.pairs else [(configs[i], configs[j]) for i in range(len(configs)) for j in range(i + 1, len(configs))]
    for ca, cb in pairs:
        d = decompose(cell, ca, cb, a.smooth)
        rows, knee = table(d, a.max_n, a.target)
        print(f"\n{ca}  vs  {cb}   (T={d['T']} tasks, observed mean delta {d['mean_delta']:+.3f}, "
              f"task-heterogeneity SD {math.sqrt(d['heterogeneity_var']):.3f}, trial-noise var/pair {d['noise_var']:.3f})")
        print("  N  | CI half-width | MDE@80% power | share of variance from trial noise")
        for n, hw, mde, share in rows:
            mark = "  <- target reachable" if mde <= a.target and (n == 1 or rows[n - 2][2] > a.target) else ""
            print(f" {n:>3} |    ±{hw:.3f}     |    {mde:.3f}      |   {share:5.0%}{mark}")
        print(f"  diminishing returns (trial noise <= heterogeneity) from N = {knee}")
