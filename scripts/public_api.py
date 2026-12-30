"""Readiness and small, sequential public API acceptance checks."""

import json
import math
import os
import statistics
import time
from http.client import HTTPMessage
from pathlib import Path
from typing import Any
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from release import require

DATA = Path("artifacts/m03/v1")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(
    url: str,
    *,
    data: bytes | None = None,
    method: str | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 20,
) -> tuple[int, HTTPMessage, bytes]:
    request = Request(url, data=data, headers=headers or {}, method=method)
    try:
        response = build_opener(NoRedirect()).open(request, timeout=timeout)
    except HTTPError as exc:
        response = exc
    with response:
        return response.status, response.headers, response.read(4_000_000)


def read(name: str) -> Any:
    return json.loads((DATA / (name + ".json")).read_bytes())


def verify_prediction(answer: dict[str, Any]) -> None:
    sample, cat = read("prediction"), read("catalogue")
    key = "best-11000"
    require(
        answer["model_id"] == sample["model_id"] == cat["aliases"]["best"] == key
        and answer["rules_version"] == cat["rules_version"]
        and answer["observation_version"] == cat["observation_version"]
        and answer["sha256"] == cat["models"][key]["standard"]["sha256"]
        and answer["action"] == sample["action"]
        and len(answer["q_values"]) == 3
        and all(
            math.isfinite(x) and abs(x - y) <= 1e-5 * (1 + abs(y))
            for x, y in zip(answer["q_values"], sample["q_values"], strict=True)
        ),
        "Prediction mismatch",
    )


class Service:
    def __init__(self, base: str, origin: str, commit: str) -> None:
        self.base, self.origin, self.commit = base, origin, commit

    def call(
        self,
        path: str,
        body: dict[str, Any] | None = None,
        status: int = 200,
        origin: str | None = None,
        preflight: bool = False,
    ) -> Any:
        headers = {"Origin": origin or self.origin, "Content-Type": "application/json"}
        if preflight:
            headers.update(
                {
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "content-type",
                }
            )
        code, received, raw = fetch(
            self.base + path,
            data=json.dumps(body).encode() if body is not None else None,
            method="OPTIONS" if preflight else None,
            headers=headers,
        )
        require(code == status, f"{path} HTTP {code}")
        expected = self.origin if headers["Origin"] == self.origin else None
        require(
            received.get("Access-Control-Allow-Origin") == expected, "CORS mismatch"
        )
        if preflight:
            if status == 200:
                require(
                    "POST" in received["Access-Control-Allow-Methods"]
                    and "content-type"
                    in received["Access-Control-Allow-Headers"].lower(),
                    "Preflight mismatch",
                )
            return raw
        if path == "/docs":
            return raw
        require("application/json" in received.get("Content-Type", ""), "Expected JSON")
        return json.loads(raw)

    def ready(self):
        status, _, raw = fetch(self.base + "/health", timeout=12)
        if status != 200:
            return False
        health = json.loads(raw)
        return (
            health.get("status") == "ok"
            and health.get("rules_version") == read("catalogue")["rules_version"]
            and health.get("revision") == self.commit
        )

    def prediction(self):
        body = {
            "model_id": "best-11000",
            "observation": read("prediction")["observation"],
        }
        start = time.perf_counter()
        result = self.call("/predict", body)
        elapsed = (time.perf_counter() - start) * 1000
        verify_prediction(result)
        return elapsed

    def validate(self):
        require(self.ready(), "Incorrect revision")
        cat, actual = read("catalogue"), self.call("/models")
        for field in [
            "schema_version",
            "aliases",
            "rules_version",
            "observation_version",
            "data",
        ]:
            require(cat[field] == actual[field], "Wrong catalogue")
        require(actual["models"].keys() == cat["models"].keys(), "Wrong models")
        for key, model in actual["models"].items():
            for field in [
                "model_id",
                "standard",
                "episodes",
                "transitions",
                "milestone",
            ]:
                require(model[field] == cat["models"][key][field], "Wrong model")
        self.call("/predict", preflight=True)
        self.call(
            "/predict", preflight=True, status=400, origin="https://refused.invalid"
        )
        first = self.prediction()
        for body, status in [
            ({"model_id": "best", "observation": [0]}, 422),
            ({"model_id": "missing", "observation": [0] * 57}, 404),
            ({"model_id": "best", "observation": [0] * 57, "extra": "x" * 8192}, 413),
        ]:
            require(
                self.call("/predict", body, status).get("detail"),
                "Missing error detail",
            )
        metrics = self.call("/metrics")
        for name in ("training", "validation", "final"):
            require(metrics[name] == read(name), "Incorrect published data")
        require(
            all(
                metrics["predictions_by_status"][str(code)] >= 1
                for code in (200, 404, 413, 422)
            ),
            "Missing counters",
        )
        require(b"swagger" in self.call("/docs").lower(), "Missing Swagger UI")
        require(
            "post" in self.call("/openapi.json")["paths"]["/predict"], "Missing OpenAPI"
        )
        return first


def wait_for(check, seconds, interval=10):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            if check():
                return
        except (OSError, json.JSONDecodeError):
            pass
        time.sleep(interval)
    raise TimeoutError("Readiness timeout")


if __name__ == "__main__":
    service = Service(
        os.environ["API_ORIGIN"], os.environ["SPACE_ORIGIN"], os.environ["GITHUB_SHA"]
    )
    start = time.perf_counter()
    wait_for(service.ready, 180)
    ready = (time.perf_counter() - start) * 1000
    first = service.validate()
    samples = sorted(service.prediction() for _ in range(20))
    print(
        json.dumps(
            {
                "health_ms": ready,
                "first_ms": first,
                "n": len(samples),
                "median_ms": statistics.median(samples),
                "p95_ms": samples[18],
                "errors": 0,
            }
        )
    )
