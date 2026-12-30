"""Validation replay is the last gate before freezing the four V1 agents."""

from collections import Counter

from serpentlab.game import Difficulty
from serpentlab.inference.runtime import Policy

from .files import (
    BEST,
    CAMPAIGN,
    LAST,
    LEVELS,
    PUBLIC,
    RUN,
    VALIDATION,
    Record,
    check,
    model_path,
    read,
    save,
)
from .parity import check_catalogue, parity
from .replay import COLLISIONS, play, prediction


def breakdown(diagnostics: list[Record]) -> Record:
    rows: Record = {}
    for level in LEVELS:
        rows[level] = {}
        for reason in COLLISIONS:
            group = [
                d
                for d in diagnostics
                if d["difficulty"] == level and d["reason"] == reason
            ]
            rows[level][reason.value] = [
                sum(d["alternatives"] == i for d in group) for i in range(3)
            ]
    return {
        "by_level": rows,
        "by_alternatives": [
            sum(d["alternatives"] == i for d in diagnostics) for i in range(3)
        ],
        "branches": dict(
            Counter(
                str(d["branch_steps_back"] or "unknown")
                for d in diagnostics
                if d["alternatives"] == 0
            )
        ),
    }


def validate() -> None:
    parity()
    models = check_catalogue()
    saved: list[Record] = read(CAMPAIGN / "evaluations.json")
    overview: Record = {}
    examples: Record = {}
    for name in (BEST, LAST):
        policy = Policy(model_path(name))
        expected = next(
            r for r in saved if r["sha256"] == models[name]["source_sha256"]
        )
        diagnostics: list[Record] = []
        records = [
            play(
                name,
                policy,
                d,
                s,
                diagnostics=diagnostics,
                examples=examples if name == BEST else None,
            )
            for d in Difficulty
            for s in VALIDATION
        ]
        scores = {
            k: [r["score"] for r in records if r["difficulty"] == k] for k in LEVELS
        }
        reasons = dict(Counter(r["reason"] for r in records))
        periods = dict(Counter(str(r["period"]) for r in records if r["period"]))
        print(name, sum(map(sum, scores.values())), reasons, periods)
        check(
            scores == expected["scores"]
            and reasons == expected["reasons"]
            and periods == expected["periods"],
            f"Validation mismatch for {name}",
        )
        save(RUN / f"validation-{name}.json", records)
        save(RUN / f"collisions-{name}.json", diagnostics)
        overview[name] = {
            "total": sum(map(sum, scores.values())),
            "reasons": reasons,
            "periods": periods,
            **breakdown(diagnostics),
        }
    save(RUN / "diagnosis.json", overview)
    save(
        PUBLIC / "examples.json",
        {
            "rules_version": read(PUBLIC / "catalogue.json")["rules_version"],
            "step_origin": 1,
            "examples": examples,
        },
    )
    example = prediction(examples.get("avoidable") or examples["trapped"])
    save(PUBLIC / "prediction.json", example)
    print("Examples", list(examples))
