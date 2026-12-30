"""Verify read-only campaign evidence before any held-out evaluation."""

import hashlib
import math
from collections import Counter
from itertools import accumulate
from pathlib import Path
from statistics import mean

from serpentlab.game import Difficulty
from serpentlab.training.campaign.config import Parameters
from serpentlab.training.campaign.progression import Episode, statistics

from .files import (
    BEST,
    CAMPAIGN,
    FIXTURE,
    LAST,
    LEVELS,
    LIMIT,
    PUBLIC,
    RUN,
    TEST,
    VALIDATION,
    Record,
    check,
    hashes,
    read,
    save,
    sha,
)


def training_hash() -> str:
    root = Path("src/serpentlab")
    code = hashlib.sha256()
    for path in sorted(root.rglob("*.py")):
        if path.relative_to(root).parts[0] in ("inference", "evaluation"):
            continue
        code.update(str(path).encode())
        code.update(path.read_bytes())
    return code.hexdigest()


def counts(rows: list[Record]) -> dict[str, int]:
    return dict(Counter(r["difficulty"] for r in rows))


def verify_history(summary: Record, params: Parameters) -> Record:
    finished: list[Record] = read(CAMPAIGN / "episodes.json")
    active: list[Record] = summary["active"]
    order = params.plan.shuffled(params.dqn.seed)
    assigned = sorted(finished + active, key=lambda r: r["number"])
    check(
        len(finished) == 12002
        and len(active) == 32
        and len(assigned) == summary["assigned"] == 12034,
        "Episode counts",
    )
    check(params.plan.totals == (4500, 4200, 3300) and len(order) == 12000, "Plan")
    for i, row in enumerate(assigned):
        check(
            row["number"] == i + 1
            and row["seed"] == 100000 + i
            and row["extra"] == (i >= 12000)
            and row["difficulty"] == (order[i] if i < len(order) else Difficulty.HARD),
            "Assignment, phase or seed mismatch",
        )
    seeds = {r["seed"] for r in assigned}
    check(
        not (
            seeds.intersection(TEST)
            or seeds.intersection(VALIDATION)
            or set(VALIDATION).intersection(TEST)
        ),
        "Seed overlap",
    )
    episodes = [Episode.model_validate(r) for r in finished]
    check(statistics(episodes) == summary["observed"], "Episode scores or reasons")
    history: list[Record] = read(CAMPAIGN / "history.json")
    check(
        [t for h in history for t in h["thresholds"]] == list(range(100, 12001, 100)),
        "Missing history",
    )
    for h in history:
        steps = h["vector_steps"]
        check(
            h["transitions"] == 32 * steps
            and h["updates"] == 8 * max(0, steps - 32)
            and h["assigned"] == h["episodes"] + 32
            and h["capacity"] == 49984
            and h["stored"] == min(h["transitions"], 49984)
            and h["levels"] == statistics(episodes[: h["episodes"]])
            and math.isclose(
                h["epsilon"], max(0.05, 1 - 0.95 * h["transitions"] / 300000)
            ),
            "Incorrect historical measurement",
        )
    for key in (
        "episodes",
        "transitions",
        "moves",
        "updates",
        "assigned",
        "vector_steps",
        "stored",
    ):
        check(summary[key] == history[-1][key], f"Final {key}")
    phases: list[Record] = []
    first = 1
    for end in accumulate(map(sum, params.plan.phases)):
        rows = assigned[first - 1 : end]
        phases.append(
            {
                "first": first,
                "last": end,
                "assigned": counts(rows),
                "completed": counts([r for r in rows if "score" in r]),
            }
        )
        first = end + 1
    extra = assigned[len(order) :]
    check(len(extra) == summary["extra"] == 34, "Extra scenarios")
    logs = Path("runs/checks/m02d-01/training.log")
    import json

    events: list[Record] = [
        json.loads(line)["progress"]
        for line in logs.read_text().splitlines()
        if line.startswith('{"progress"')
    ]
    for phase in phases:
        phase["first_observed_step"] = next(
            e for e in events if e["assigned"] >= phase["first"]
        )
    return {
        "measurements": history,
        "phases": phases,
        "completed": counts(finished),
        "active": counts(active),
        "extra_assigned": counts(extra),
        "extra_completed": counts([r for r in extra if "score" in r]),
        "training_seeds": [min(seeds), max(seeds)],
        "phase_log_sha256": sha(logs),
    }


def verify_validations(summary: Record) -> list[Record]:
    evaluations: list[Record] = read(CAMPAIGN / "evaluations.json")
    catalogue: list[Record] = read(CAMPAIGN / "catalogue.json")
    expected = [0, 100, 500, 1000, 2500, 5000, 8000, 12000]
    check(
        [x["milestone"] for x in catalogue] == expected
        and catalogue == summary["generations"],
        "Generation catalogue",
    )
    check(
        [x["milestone"] for x in evaluations]
        == sorted(set(expected + list(range(1000, 12001, 1000))))
        and len(evaluations) == 16,
        "Validation milestones",
    )
    history = {h["transitions"]: h["episodes"] for h in read(CAMPAIGN / "history.json")}
    history[0] = 0
    for row in evaluations:
        file = CAMPAIGN / row["file"]
        check(
            file.resolve().is_relative_to((CAMPAIGN / "generations").resolve())
            and sha(file) == row["sha256"],
            "Candidate digest",
        )
        check(
            row["first_seed"] == VALIDATION.start
            and row["per_level"] == 30
            and row["episodes"] == history[row["transitions"]]
            and row["milestone"] <= row["episodes"] <= row["milestone"] + 31,
            "Validation identity",
        )
        scores: dict[str, list[int]] = row["scores"]
        check(
            set(scores) == set(LEVELS) and all(len(x) == 30 for x in scores.values()),
            "Validation sample",
        )
        check(
            row["averages"] == {k: mean(v) for k, v in scores.items()}
            and row["mean"] == sum(map(sum, scores.values())) / 90
            and row["inactivity_rate"] == row["reasons"].get("inactivity", 0) / 90
            and sum(row["reasons"].values()) == 90
            and row["cycles"] == sum(row["periods"].values()),
            "Validation statistics",
        )
    for g in catalogue:
        v = next(v for v in evaluations if v["milestone"] == g["milestone"])
        check(all(g[k] == v[k] for k in g), "Generation mismatch")
    winner = min(
        evaluations, key=lambda x: (-x["mean"], x["inactivity_rate"], x["milestone"])
    )
    check(
        winner["episodes"] == summary["best"] == 11000
        and winner["transitions"] == 909984,
        "Wrong winner",
    )
    for key, row, total in (("best", winner, 2879), ("last", evaluations[-1], 2713)):
        check(
            sha(CAMPAIGN / (key + ".pt")) == row["sha256"]
            and sum(map(sum, row["scores"].values())) == total
            and all(row[k] == v for k, v in summary["selection"][key].items()),
            "Selected weights",
        )
    check(
        evaluations[-1]["file"] == "generations/G12000.pt"
        and winner["reasons"]["self_collision"] == 79,
        "Reference results",
    )
    return evaluations


def audit() -> list[Record]:
    identity = read(CAMPAIGN / "campaign.json")
    summary = read(CAMPAIGN / "summary.json")
    params = Parameters.read()
    check(
        identity["source"] == training_hash()
        and identity["params"] == params.model_dump(mode="json")
        and identity["run_id"] == "86d0d153d39c4148a9764c6872462a6f"
        and params.profile.episode_limit == LIMIT
        and params.dqn.seed == 42,
        "Training source/config",
    )
    check(
        (summary["episodes"], summary["transitions"], summary["updates"])
        == (12002, 1064032, 265752)
        and summary["stop"] == ["episodes"],
        "Incomplete campaign",
    )
    check(
        sha(FIXTURE)
        == "fff0955239d722ed1e2f8a26be0e5d8bf95793aa2af94fdae747e9771d7d7a61",
        "Reference cases changed",
    )
    for path in (CAMPAIGN / "checkpoints").glob("step-*"):
        check(
            read(path / "manifest.json")
            == {f: sha(path / f) for f in ("training.pt", "state.json")},
            "Checkpoint integrity",
        )
    history = verify_history(summary, params)
    evaluations = verify_validations(summary)
    save(
        RUN / "audit.json",
        {
            "identity": identity,
            "hashes": hashes(CAMPAIGN),
            "fixture": sha(FIXTURE),
            "params": sha(Path("params.yaml")),
            "validation_count": len(evaluations),
            "best": BEST,
            "last": LAST,
        },
    )
    save(PUBLIC / "training.json", history)
    clean = [
        {k: v for k, v in row.items() if k not in ("file", "sha256")}
        for row in evaluations
    ]
    save(PUBLIC / "validation.json", clean)
    return [v for v in evaluations if v["generations"] or v["milestone"] == 11000]
