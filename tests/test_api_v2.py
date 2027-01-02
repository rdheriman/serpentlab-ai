"""Development-only local contract and memory isolation."""

import json
from pathlib import Path
from shutil import copytree
from typing import Any

import pytest
from fastapi.testclient import TestClient

from serpentlab.api.app import PUBLIC, create_app
from serpentlab.api.decisions import MODELS, Assets, create_actor, decide
from serpentlab.api.limits import MAX_DECISION_BYTES
from serpentlab.api.v2 import example
from serpentlab.evaluation.planning.geometry import View
from serpentlab.game import Difficulty, Game
from serpentlab.survival.policy import Hybrid

ROOT = Path("resources/v2/live")
Q07 = "T4-42-250016-Q07"
T4 = "T4-42-250016-A0"
ROUTE = "/v2/decide"
models = pytest.mark.skipif(not ROOT.is_dir(), reason="Local M09 development weights")


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(create_app(v2_root=ROOT))


def body() -> dict[str, Any]:
    return json.loads(json.dumps(example()))


@pytest.mark.parametrize(
    "field", ["seed", "action", "q_values", "expected", "food_rng", "model_url", "obs"]
)
def test_no_hidden_inputs(client: TestClient, field: str) -> None:
    r = client.post(ROUTE, json={**body(), field: "secret-sentinel"})
    assert r.status_code == 422 and "secret-sentinel" not in r.text


@pytest.mark.parametrize(
    "key,value",
    [
        ("since", 150),
        ("direction", 2),
        ("body", [[7, 7], [7, 7], [6, 7]]),
        ("target", [7, 7]),
        ("width", 16),
        ("height", True),
        ("end_reason", "obstacle"),
        ("obstacles", []),
        ("moves", 2),
        ("score", 1),
        ("steps", 1.0),
        ("body", [[0, 0]] * 225),
        ("target", [0, -1]),
    ],
)
def test_invalid_geometry(client: TestClient, key: str, value: object) -> None:
    b = body()
    b["state"][key] = value
    assert client.post(ROUTE, json=b).status_code == 422


def test_bounded(client: TestClient) -> None:
    r = client.post(ROUTE, content=b" " * (MAX_DECISION_BYTES + 1))
    assert r.status_code == 413
    r = client.post(ROUTE, content=iter([b" " * 100000, b" " * 100000]))
    assert r.status_code == 413
    assert client.post(ROUTE, json=dict(body(), contract="old")).status_code == 422
    assert (
        client.post(ROUTE, json=dict(body(), memory={"plan": "0" * 151})).status_code
        == 422
    )


@models
def test_aliases_and_contract(client: TestClient) -> None:
    assets = Assets(ROOT, PUBLIC)
    assert assets.policy(Q07) is assets.policy(T4)
    info = client.get("/v2/agents").json()
    for agent in MODELS:
        item = info["agents"][agent]
        assert item["available"]
        b = dict(body(), agent=agent, weights=item["weights"])
        first = client.post(ROUTE, json=b)
        assert first.status_code == 200 and "server-timing" in first.headers
        assert first.json() == client.post(ROUTE, json=b).json()
        assert (first.json()["q_values"] is None) == (agent == "A6")
        assert client.post("/predict", json=b).status_code == 422
    b = dict(body(), weights="f" * 64)
    assert client.post(ROUTE, json=b).status_code == 422


@models
def test_damaged_weights(tmp_path: Path) -> None:
    root = copytree(ROOT, tmp_path / "onnx")
    client = TestClient(create_app(v2_root=root))
    assert client.post(ROUTE, json=body()).status_code == 200
    path = root / "T4-42-250016.onnx"
    for mode in ("corrupt", "missing"):
        if mode == "corrupt":
            path.write_bytes(b"corrupt")
        else:
            path.unlink()
        rows = client.get("/v2/agents").json()["agents"]
        assert {a for a in rows if not rows[a]["available"]} == {Q07, T4}
        assert client.post(ROUTE, json=body()).status_code == 503
        plain = dict(body(), agent="A6", weights=None)
        assert client.post(ROUTE, json=plain).json()["raw"] is None
        sample = json.loads((PUBLIC / "prediction.json").read_bytes())
        pred = {k: sample[k] for k in ("model_id", "observation")}
        assert client.post("/predict", json=pred).status_code == 200
    (root / "catalogue.json").write_bytes(b"{}")
    assert client.post(ROUTE, json=body()).status_code == 503
    assert client.post(ROUTE, json=plain).status_code == 200


@models
def test_stale_plan_on_copy() -> None:
    game = Game(Difficulty.MEDIUM, 40001)
    start = View.visible(game.state)
    actor = create_actor(Q07, start, Assets(ROOT, PUBLIC).policy(Q07))
    assert isinstance(actor, Hybrid)
    # The official traces have no invalidation. Deliberately attach a stale step.
    actor.plan_steps.append((actor.grid.node(start), 2))
    turn = decide(actor, start, 72)
    assert turn.invalid and not actor.plan_steps


def test_openapi_live_sentinel(client: TestClient) -> None:
    spec = client.get("/openapi.json").json()
    media = spec["paths"][ROUTE]["post"]["requestBody"]["content"]["application/json"]
    assert body() == media["example"] == media["schema"]["examples"][0]


def test_concurrency_gate() -> None:
    import asyncio
    from collections import Counter

    from starlette.types import Message, Receive, Scope, Send

    from serpentlab.api.limits import PredictionLimit

    async def contention() -> list[int]:
        release = asyncio.Event()
        entered = asyncio.Event()
        statuses: list[int] = []
        scope: Scope = {"type": "http", "method": "POST", "path": ROUTE, "headers": []}

        async def receive() -> Message:
            return {"type": "http.request", "body": b"{}"}

        async def send(message: Message) -> None:
            if "status" in message:
                statuses.append(message["status"])

        async def app(scope: Scope, receive: Receive, send: Send) -> None:
            entered.set()
            await release.wait()
            await send({"type": "http.response.start", "status": 200})

        wrapped = PredictionLimit(app, Counter())
        tasks: list[asyncio.Task[None]] = []
        for _ in range(2):
            entered.clear()
            tasks.append(asyncio.create_task(wrapped(scope, receive, send)))
            await asyncio.wait_for(entered.wait(), 1)
        try:
            await asyncio.wait_for(wrapped(scope, receive, send), 1)
        finally:
            release.set()
            await asyncio.gather(*tasks)
        assert wrapped.active == 0
        return statuses

    assert asyncio.run(contention()) == [429, 200, 200]
