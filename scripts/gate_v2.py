"""Bounded, anonymous V1/V2 HTTP probe. Development positions only."""

import json
import math
import statistics
import time
from pathlib import Path

from public_api import Service
from release import digest, require

ROOT = Path("resources/v2")


def load(name):
    return json.loads((ROOT / (name + ".json")).read_bytes())


def compare(actual, expected):
    for key, value in expected.items():
        if key == "q_values" and value is not None:
            require(
                len(value) == 3
                and all(
                    math.isfinite(x) and abs(x - y) <= 1e-5 * (1 + abs(y))
                    for x, y in zip(actual[key], value, strict=True)
                ),
                "Q mismatch",
            )
        else:
            require(actual[key] == value, "Mismatch in " + key)


def qualify(service: Service):
    require(service.ready(), "Revision mismatch")
    caps = load("capabilities")
    require(caps["version"] == digest(ROOT / "live/catalogue.json"), "Signature")
    require(service.call("/v2/agents") == caps, "Agent catalogue")
    path = "/v2/decide"
    require("post" in service.call("/openapi.json")["paths"][path], "Missing V2")
    service.call(path, preflight=True)
    service.call(path, preflight=True, status=400, origin="https://refused.invalid")
    v1 = load("predictions")
    require(len(v1["models"]) == 10, "Missing V1 model")
    for model, expected in v1["models"].items():
        body = {"model_id": model, "observation": v1["observation"]}
        compare(service.call("/predict", body), expected)

    samples = load("samples")
    starts = {(s["query"]["agent"], s["query"]["level"]) for s in samples[:18]}
    require(
        starts == {(a, d) for a in caps["agents"] for d in ("0x1", "8x1", "4x3")}
        and [s["query"]["step"] for s in samples] == [1] * 18 + list(range(961, 980)),
        "Incomplete development probe",
    )
    memory = None
    times = []
    for row in samples:
        body, expected = row["query"], row["expected"]
        step = body["step"]
        require(body["state"]["steps"] == step - 1, "Wrong pre-decision state")
        if step > 961:
            body = dict(body, memory=memory)
        start = time.perf_counter()
        actual = service.call(path, body)
        times.append((time.perf_counter() - start) * 1000)
        compare(actual, {k: v for k, v in body.items() if k not in ("state", "memory")})
        compare(actual, expected)
        order = ["straight", "left", "right"] if expected["q_values"] else None
        require(actual["q_order"] == order, "Action order")
        memory = actual["memory"]
        if step == 961:
            state = body["state"]
            require(
                (state["score"], state["since"], state["direction"]) == (59, 108, 2)
                and (actual["raw"], actual["action"]) == (0, 2)
                and len(actual["plan"]) == 19,
                "Unexpected detour",
            )
            require(service.call(path, body) == actual, "Stateful prediction")
    require(not memory["plan"], "Unfinished detour")
    return dict(
        v1=10,
        v2=38,
        n=len(times),
        median_ms=statistics.median(times),
        p95_ms=sorted(times)[math.ceil(len(times) * 0.95) - 1],
    )
