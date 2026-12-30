"""Exercise the public release via ASGI, without any training data dependency."""

import json
from collections.abc import Iterator
from pathlib import Path
from shutil import copyfile

import numpy as np
import pytest
from fastapi.testclient import TestClient

from serpentlab.api.app import PUBLIC, create_app
from serpentlab.api.limits import MAX_BYTES


@pytest.fixture(scope="module")
def client() -> Iterator[TestClient]:
    with TestClient(create_app()) as api:
        yield api


def test_docs_catalogue_and_metrics(client: TestClient) -> None:
    assert client.get("/health").json()["status"] == "ok"
    assert client.get("/docs").status_code == 200
    paths = client.get("/openapi.json").json()["paths"]
    body = paths["/predict"]["post"]["requestBody"]["content"]
    sample = body["application/json"]["schema"]["examples"][0]
    source = json.loads((PUBLIC / "prediction.json").read_bytes())
    assert sample == {key: source[key] for key in ("model_id", "observation")}
    metrics = client.get("/metrics").json()
    for key in ("training", "validation", "final"):
        assert metrics[key] == json.loads((PUBLIC / f"{key}.json").read_bytes())


@pytest.mark.parametrize("alias", ["best", "last", "historical"])
def test_predictions(client: TestClient, alias: str) -> None:
    catalog = client.get("/models").json()
    model_id = catalog["aliases"][alias]
    sample = json.loads((PUBLIC / "prediction.json").read_bytes())
    data = {"model_id": alias, "observation": sample["observation"]}
    response = client.post("/predict", json=data)
    assert response.status_code == 200
    result = response.json()
    assert result["model_id"] == model_id
    assert result["sha256"] == catalog["models"][model_id]["standard"]["sha256"]
    assert result["observation_version"] == catalog["observation_version"]
    assert result["rules_version"] == sample["rules_version"]
    assert result["action"] == np.argmax(result["q_values"])
    data["model_id"] = model_id
    assert client.post("/predict", json=data).json() == result
    if alias == "best":
        assert sample["action"] == result["action"]
        np.testing.assert_allclose(
            sample["q_values"], result["q_values"], atol=1e-5, rtol=1e-5
        )


@pytest.mark.parametrize(
    "value", [None, True, False, "1", [], {}, -1.00001, 1.00001, 10**100]
)
def test_invalid_element(client: TestClient, value: object) -> None:
    data = {"model_id": "best", "observation": [value] + [0] * 56}
    assert client.post("/predict", json=data).status_code == 422


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity", "1e900"])
def test_nonfinite(client: TestClient, literal: str) -> None:
    raw = json.dumps({"model_id": "best", "observation": ["x"] + [0] * 56})
    response = client.post(
        "/predict",
        content=raw.replace('"x"', literal),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422


@pytest.mark.parametrize(
    "change",
    [
        {"model_id": True},
        {"model_id": 1},
        {"model_id": ""},
        {"model_id": "../models/g0.onnx"},
        {"path": "g0.onnx"},
        {"observation": [0] * 56},
        {"observation": [0] * 58},
        {"observation": "0" * 57},
        {"observation": None},
    ],
)
def test_invalid_input(client: TestClient, change: dict[str, object]) -> None:
    data = {"model_id": "best", "observation": [0] * 57, **change}
    assert client.post("/predict", json=data).status_code == 422


def test_unknown_and_unavailable(client: TestClient, tmp_path: Path) -> None:
    data = {"model_id": "unknown", "observation": [0] * 57}
    assert client.post("/predict", json=data).status_code == 404
    data["model_id"] = "g0"
    with TestClient(create_app(tmp_path)) as broken:
        assert broken.get("/health").status_code == 503
        copyfile(PUBLIC / "catalogue.json", tmp_path / "catalogue.json")
        assert broken.get("/metrics").status_code == 503
        assert broken.post("/predict", json=data).status_code == 503
        (tmp_path / "models").mkdir()
        raw = (PUBLIC / "models/g0.onnx").read_bytes()
        (tmp_path / "models/g0.onnx").write_bytes(raw[::-1])
        assert broken.post("/predict", json=data).status_code == 503


def test_cors(monkeypatch: pytest.MonkeyPatch) -> None:
    origin = "http://localhost:5213"
    monkeypatch.setenv("SERPENTLAB_ORIGINS", origin)
    with TestClient(create_app()) as api:
        headers = {"Origin": origin, "Access-Control-Request-Method": "POST"}
        response = api.options("/predict", headers=headers)
        assert response.headers["Access-Control-Allow-Origin"] == origin
        headers["Origin"] = "https://example.invalid"
        assert api.options("/predict", headers=headers).status_code == 400


def test_public_revision(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RENDER_GIT_COMMIT", "a" * 40)
    with TestClient(create_app()) as api:
        assert api.get("/health").json()["revision"] == "a" * 40
    monkeypatch.setenv("RENDER_GIT_COMMIT", "invalid")
    with TestClient(create_app()) as api:
        assert "revision" not in api.get("/health").json()


def test_prediction_limit_and_aggregates() -> None:
    origin = "http://localhost:4173"
    headers = {"Origin": origin, "Content-Type": "application/json"}
    raw = json.dumps({"model_id": "best", "observation": [0] * 57}).encode()
    full = raw.ljust(MAX_BYTES)
    with TestClient(create_app()) as api:
        assert api.post("/predict", headers=headers, content=full).status_code == 200
        for content in (full + b" ", iter([full, b" "])):
            response = api.post("/predict", headers=headers, content=content)
            assert response.status_code == 413
            assert response.headers["Access-Control-Allow-Origin"] == origin
            assert response.json() == {"detail": "Corps trop volumineux"}
        assert api.post("/predict", json={}).status_code == 422
        assert api.get("/metrics").json()["predictions_by_status"] == {
            "200": 1,
            "413": 2,
            "422": 1,
        }
    with TestClient(create_app()) as api:
        assert api.get("/metrics").json()["predictions_by_status"] == {}
