"""Only this explicit command may evaluate the four frozen policies."""

import math

from serpentlab.game import Difficulty, EndReason
from serpentlab.inference.runtime import Policy

from .files import (
    AGENTS,
    LIMIT,
    PUBLIC,
    RANDOM,
    RUN,
    TEST,
    Record,
    check,
    model_path,
    read,
    save,
    sha,
)
from .protocol import evidence
from .replay import play
from .statistics import summarize


def evaluate() -> None:
    frozen = read(RUN / "manifest.json")
    check(frozen == evidence(), "Protocol mismatch, refusing held-out evaluation")
    protocol = sha(RUN / "manifest.json")
    if (RUN / "receipt.json").exists():
        receipt = read(RUN / "receipt.json")
        check(
            receipt["protocol"] == protocol
            and receipt["count"] == 1200
            and receipt["summary"] == sha(PUBLIC / "final.json")
            and receipt["batches"]
            == {f.name: sha(f) for f in (RUN / "episodes").glob("*.json")}
            and len(receipt["batches"]) == 12,
            "Recorded result integrity",
        )
    results: list[Record] = []
    for agent in AGENTS:
        policy = None if agent == RANDOM else Policy(model_path(agent))
        for level in Difficulty:
            path = RUN / "episodes" / f"{agent}-{level.value}.json"
            if not path.exists():
                rows = [play(agent, policy, level, s) for s in TEST]
                save(path, {"protocol": protocol, "records": rows})
            batch = read(path)
            check(batch["protocol"] == protocol, "Foreign results")
            records: list[Record] = batch["records"]
            check(
                [(r["model_id"], r["difficulty"], r["seed"]) for r in records]
                == [(agent, level.value, s) for s in TEST],
                "Invalid batch",
            )
            for r in records:
                check(
                    r["reason"] in {*EndReason, "transition_limit"}
                    and 0 <= r["score"] <= r["moves"] <= r["transitions"] <= LIMIT
                    and math.isfinite(r["score"]),
                    "Invalid outcome",
                )
            results.extend(records)
            print(agent, level.value, len(records), flush=True)
    summary = summarize(results, TEST)
    save(
        PUBLIC / "final.json",
        {
            "schema_version": 1,
            "protocol_sha256": protocol,
            "seeds": [TEST.start, TEST.stop - 1],
            **summary,
        },
    )
    save(
        RUN / "receipt.json",
        {
            "protocol": protocol,
            "count": len(results),
            "summary": sha(PUBLIC / "final.json"),
            "batches": {f.name: sha(f) for f in (RUN / "episodes").glob("*.json")},
        },
    )
