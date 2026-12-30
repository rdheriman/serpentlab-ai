"""Check persisted ONNX outputs independently of the PyTorch export process."""

import numpy as np

from serpentlab.inference.runtime import Policy
from serpentlab.training.observation import Observation

from .files import (
    FIXTURE,
    LEGACY,
    PUBLIC,
    REFERENCE,
    RUN,
    Record,
    check,
    model_path,
    read,
    save,
    sha,
)

TOL = 1e-5


def compare(expected: Observation, actual: Observation, *, decisions: bool) -> Record:
    check(
        expected.dtype == actual.dtype == np.float32
        and expected.shape == actual.shape
        and np.isfinite(expected).all()
        and np.isfinite(actual).all(),
        "Invalid predictions",
    )
    difference = np.abs(actual - expected)
    result: Record = {
        "max_abs": float(difference.max()),
        "samples": len(expected),
        "outside_tolerance": int(
            np.count_nonzero(difference > TOL + TOL * np.abs(expected))
        ),
    }
    if decisions:
        wrong = np.flatnonzero(actual.argmax(axis=1) != expected.argmax(axis=1))
        ranked = np.sort(expected, axis=1)
        margins = ranked[:, -1] - ranked[:, -2]
        result.update(
            min_margin=float(min(margins)),
            actions_differ=int(len(wrong)),
            near_ties=int((margins <= TOL).sum()),
            disagreements=[
                {
                    "index": int(i),
                    "expected": expected[i].tolist(),
                    "actual": actual[i].tolist(),
                    "margin": float(margins[i]),
                }
                for i in wrong
            ],
        )
    return result


def check_catalogue() -> dict[str, Record]:
    meta = read(RUN / "export.json")
    check(
        sha(PUBLIC / "catalogue.json") == meta["catalogue"]
        and sha(RUN / "pytorch.npz") == meta["torch_reference"],
        "Export integrity",
    )
    models: dict[str, Record] = read(PUBLIC / "catalogue.json")["models"]
    for name, row in models.items():
        for key in ("standard", "inspection"):
            item = row[key]
            if item:
                path = model_path(name, key == "inspection")
                check(
                    path == PUBLIC / item["path"]
                    and sha(path) == item["sha256"]
                    and path.stat().st_size == item["bytes"],
                    "Model integrity",
                )
    check(sha(model_path(LEGACY)) == REFERENCE, "Historical model integrity")
    return models


def parity() -> None:
    models = check_catalogue()
    results: dict[str, Record] = {}
    cases = read(FIXTURE)
    check(len(cases) == 33, "Fixture count")
    with np.load(RUN / "pytorch.npz", allow_pickle=False) as data:
        inputs = data["observations"]
        check(
            np.array_equal(
                inputs[:33], np.asarray([c["obs"] for c in cases], np.float32)
            ),
            "Historical inputs changed",
        )
        for name in models:
            standard = Policy(model_path(name))
            subset = inputs[:33] if name == LEGACY else inputs
            q = np.stack([standard.predict(x)[0] for x in subset])
            target = (
                np.asarray([c["q"] for c in cases], np.float32)
                if name == LEGACY
                else data[f"{name}_0"]
            )
            results[name] = {"standard": compare(target, q, decisions=True)}
            if name == LEGACY:
                check(
                    np.array_equal(q.argmax(axis=1), [c["action"] for c in cases]),
                    "Historical actions",
                )
            else:
                inspection = Policy(model_path(name, True), inspect=True)
                values = [inspection.predict(x) for x in inputs]
                for index, group in enumerate(zip(*values, strict=True)):
                    key = ("inspection", "relu_1", "relu_2")[index]
                    results[name][key] = compare(
                        data[f"{name}_{index}"], np.stack(group), decisions=index == 0
                    )
    save(RUN / "parity.json", {"atol": TOL, "rtol": TOL, "models": results})
    checks = [v for group in results.values() for v in group.values()]
    check(
        all(
            not v["outside_tolerance"] and not v.get("actions_differ", 0)
            for v in checks
        ),
        "Prediction discrepancy, see parity.json",
    )
    print(f"{len(checks)} output comparisons passed")
