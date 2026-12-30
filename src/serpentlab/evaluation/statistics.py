"""Paired, seed-cluster bootstrap and per-agent descriptive statistics."""

from collections import Counter
from statistics import mean, median

import numpy as np

from .files import AGENTS, BEST, LAST, LEVELS, Record, check

BOOTSTRAP_SEED = 4203
REPLICATES = 10_000


def describe(rows: list[Record]) -> Record:
    scores = [r["score"] for r in rows]
    return {
        "count": len(rows),
        "mean": mean(scores),
        "median": median(scores),
        "max": max(scores),
        "zero_rate": scores.count(0) / len(rows),
        "mean_steps": mean(r["transitions"] for r in rows),
        "mean_moves": mean(r["moves"] for r in rows),
        "reasons": dict(Counter(r["reason"] for r in rows)),
        "cycle_rate": sum(r["period"] is not None for r in rows) / len(rows),
        "periods": dict(
            Counter(str(r["period"]) for r in rows if r["period"] is not None)
        ),
    }


def summarize(records: list[Record], seeds: range) -> Record:
    indexed = {(r["model_id"], r["difficulty"], r["seed"]): r for r in records}
    keys = {(a, d, s) for a in AGENTS for d in LEVELS for s in seeds}
    check(
        len(records) == len(keys) and keys == indexed.keys(), "Missing or repeated case"
    )
    stats: Record = {}
    for name in AGENTS:
        groups = {d: describe([indexed[name, d, s] for s in seeds]) for d in LEVELS}
        stats[name] = {
            "levels": groups,
            "balanced_mean": mean(x["mean"] for x in groups.values()),
            "overall": describe([r for r in records if r["model_id"] == name]),
        }

    diff = np.array(
        [
            [indexed[BEST, d, s]["score"] - indexed[LAST, d, s]["score"] for s in seeds]
            for d in LEVELS
        ],
        dtype=np.float64,
    )
    rng = np.random.Generator(np.random.PCG64(BOOTSTRAP_SEED))
    indices = rng.integers(len(seeds), size=(REPLICATES, len(seeds)))
    paired: Record = {}
    for label, values in zip(
        (*LEVELS, "balanced"), [*diff, diff.mean(axis=0)], strict=True
    ):
        means = values[indices].mean(axis=1)
        paired[label] = {
            "mean_difference": float(values.mean()),
            "ci95": np.quantile(means, [0.025, 0.975]).tolist(),
        }
    return {
        "agents": stats,
        "paired_best_minus_last": paired,
        "bootstrap": {
            "replicates": REPLICATES,
            "seed": BOOTSTRAP_SEED,
            "method": "percentile, paired seeds shared across levels, PCG64",
        },
    }
