"""Freeze the identities and evidence before opening the V1 holdout."""

from importlib.metadata import version
from itertools import combinations
from pathlib import Path
from platform import python_version

from serpentlab.game import Board, Difficulty
from serpentlab.game.terrain import generate_terrain

from .audit import training_hash
from .files import (
    AGENTS,
    BEST,
    CAMPAIGN,
    FIXTURE,
    LAST,
    LIMIT,
    PUBLIC,
    RANDOM,
    RULES,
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
from .parity import check_catalogue
from .replay import RANDOM_STREAM
from .statistics import BOOTSTRAP_SEED, REPLICATES


def geometries() -> Record:
    cases = read(CAMPAIGN / "episodes.json") + read(CAMPAIGN / "summary.json")["active"]
    board = Board()
    report: Record = {}
    for level in Difficulty:
        groups = {
            "train": [e["seed"] for e in cases if e["difficulty"] == level],
            "validation": list(VALIDATION),
            "test": list(TEST),
        }
        shapes = {
            k: {generate_terrain(board, level, s) for s in seeds}
            for k, seeds in groups.items()
        }
        report[level.value] = {
            "cases": {k: len(v) for k, v in groups.items()},
            "unique": {k: len(v) for k, v in shapes.items()},
            "shared": {
                a + "_" + b: len(shapes[a] & shapes[b])
                for a, b in combinations(groups, 2)
            },
            "test_seeds_seen_geometry": [
                s
                for s in TEST
                if generate_terrain(board, level, s)
                in shapes["train"] | shapes["validation"]
            ],
        }
    return report


def evidence() -> Record:
    models = check_catalogue()
    audit = read(RUN / "audit.json")
    identity = audit["identity"]
    check(
        audit["hashes"] == hashes(CAMPAIGN)
        and audit["fixture"] == sha(FIXTURE)
        and audit["params"] == sha(Path("params.yaml"))
        and identity["source"] == training_hash(),
        "Source or campaign changed",
    )
    parity = read(RUN / "parity.json")
    check(
        parity["atol"] == parity["rtol"] == 1e-5
        and set(parity["models"]) == set(models)
        and all(
            m["outside_tolerance"] == 0 and m.get("actions_differ", 0) == 0
            for group in parity["models"].values()
            for m in group.values()
        ),
        "Parity gate failed",
    )
    diagnosis = read(RUN / "diagnosis.json")
    evaluations = read(CAMPAIGN / "evaluations.json")
    for name, total in ((BEST, 2879), (LAST, 2713)):
        check(diagnosis[name]["total"] == total, "Validation gate failed")
        rows = read(RUN / f"validation-{name}.json")
        ref = next(
            r for r in evaluations if r["sha256"] == models[name]["source_sha256"]
        )
        check(
            len(rows) == 90
            and sum(r["score"] for r in rows) == total
            and [(r["model_id"], r["difficulty"], r["seed"], r["score"]) for r in rows]
            == [
                (name, d.value, s, ref["scores"][d.value][s - VALIDATION.start])
                for d in Difficulty
                for s in VALIDATION
            ],
            "Invalid validation cases",
        )
    check(diagnosis[BEST]["reasons"]["self_collision"] == 79, "Validation collisions")
    inputs = [
        "audit.json",
        "export.json",
        "parity.json",
        "diagnosis.json",
        "geometry.json",
        *[
            f"{prefix}-{agent}.json"
            for prefix in ("validation", "collisions")
            for agent in (BEST, LAST)
        ],
    ]
    return {
        "schema_version": 1,
        "experiment": "m03-v1",
        "campaign": identity["name"],
        "training_run_id": identity["run_id"],
        "training_source": identity["source"],
        "training_config": identity["params"],
        "rules_version": RULES,
        "observation": "m02a-57-v1",
        "observation_sha256": sha(Path("src/serpentlab/training/observation.py")),
        "rules_sha256": {
            p.name: sha(p) for p in Path("src/serpentlab/game").glob("*.py")
        },
        "evaluation_sha256": {
            str(p): sha(p)
            for root in ("inference", "evaluation")
            for p in (Path("src/serpentlab") / root).glob("*.py")
        },
        "locked_dependencies": sha(Path("uv.lock")),
        "python": python_version(),
        "packages": {
            p: version(p)
            for p in ("torch", "onnx", "onnxruntime", "numpy", "mlflow-skinny")
        },
        "evidence": {k: sha(RUN / k) for k in inputs},
        "public_inputs": {
            k: sha(PUBLIC / k)
            for k in (
                "examples.json",
                "prediction.json",
                "training.json",
                "validation.json",
                "catalogue.json",
            )
        },
        "primary": BEST,
        "agents": {a: models[a] for a in AGENTS if a != RANDOM},
        "random_agent": {
            "model_id": RANDOM,
            "algorithm": "Random(str).randrange(3)",
            "seed_format": RANDOM_STREAM + "/{difficulty}/{seed}",
        },
        "test": {
            "seeds": list(TEST),
            "per_level": len(TEST),
            "agents": list(AGENTS),
            "total": len(TEST) * len(AGENTS) * len(Difficulty),
            "limit": LIMIT,
            "policy": "first argmax, no exploration, no mask",
            "inactivity": 150,
            "cycles": "period 1..50 repeated 3 times, body, direction and target",
            "paired": "best minus last, percentile bootstrap by seed across all levels",
            "bootstrap_seed": BOOTSTRAP_SEED,
            "replicates": REPLICATES,
        },
        "validation_seeds": list(VALIDATION),
        "training_seeds_inclusive": [100000, 112033],
        "sample": (
            "33 historical cases then up to 8 pre-action states "
            "per validation case, action (seed+i)%3"
        ),
        "held_out_for": "V1 only, never for selection or V2 tuning",
    }


def freeze() -> None:
    if not (RUN / "geometry.json").exists():
        save(RUN / "geometry.json", geometries())
    save(RUN / "manifest.json", evidence())
    print("Frozen V1", sha(RUN / "manifest.json"))
