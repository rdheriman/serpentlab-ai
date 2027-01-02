"""Local inference over an immutable M03 release. No training or game session."""

import json
import os
import re
from collections import Counter
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Literal, cast

import numpy as np
from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from serpentlab.inference.runtime import Policy, action

from .limits import PredictionLimit

PUBLIC = Path("artifacts/m03/v1")
LOCAL_ORIGINS = ",".join(
    f"http://{host}:{port}"
    for host in ("127.0.0.1", "localhost")
    for port in (5173, 4173)
)


class Asset(BaseModel):
    path: str = Field(pattern=r"^models/[a-zA-Z0-9_-]+\.onnx$")
    sha256: str = Field(pattern="^[0-9a-f]{64}$")
    bytes: int


class Model(BaseModel):
    model_id: str
    episodes: int | None
    transitions: int
    milestone: int | None
    standard: Asset


class Catalogue(BaseModel):
    schema_version: Literal[1]
    rules_version: str
    observation_version: str
    aliases: dict[str, str]
    models: dict[str, Model]
    data: dict[str, str]


class Features(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    model_id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$", max_length=80)
    observation: list[Annotated[float, Field(ge=-1, le=1, allow_inf_nan=False)]] = (
        Field(min_length=57, max_length=57)
    )

    @field_validator("observation", mode="before")
    @classmethod
    def numbers_only(cls, values: object) -> object:
        # JSON booleans are Python integers. Never coerce them into features.
        if not isinstance(values, list) or any(
            type(v) not in (int, float) for v in cast(list[object], values)
        ):
            raise ValueError("Nombres JSON requis")
        return cast(list[object], values)


class Result(BaseModel):
    model_id: str
    sha256: str
    rules_version: str
    observation_version: str
    action: int
    q_values: tuple[float, float, float]


def create_app(root: Path = PUBLIC, *, v2_root: Path | None = None) -> FastAPI:
    swagger = os.getenv("SERPENTLAB_SWAGGER")
    app = FastAPI(
        title="SerpentLab AI",
        version="1",
        redoc_url=None,
        docs_url=None if swagger else "/docs",
    )
    if swagger:
        from .swagger import install

        install(app, Path(swagger))
    revision = os.getenv("RENDER_GIT_COMMIT", "")
    counts: Counter[str] = Counter()
    app.add_middleware(PredictionLimit, counts=counts)
    origins = os.environ.get("SERPENTLAB_ORIGINS", LOCAL_ORIGINS)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[s.strip() for s in origins.split(",") if s.strip()],
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type"],
    )

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError) -> JSONResponse:
        if request.url.path.startswith("/v2/"):
            return JSONResponse(
                status_code=422,
                content={"detail": "État, mémoire ou version incompatible"},
            )
        # Echoing a non-finite input would break JSON serialization.
        return JSONResponse(
            status_code=422,
            content={
                "detail": "Modèle ou observation invalide. 57 nombres de −1 à 1 requis."
            },
        )

    @lru_cache(maxsize=1)
    def catalogue() -> Catalogue:
        try:
            manifest = Catalogue.model_validate_json(
                (root / "catalogue.json").read_bytes()
            )
            if any(key != m.model_id for key, m in manifest.models.items()) or any(
                key not in manifest.models for key in manifest.aliases.values()
            ):
                raise ValueError
            return manifest
        except (OSError, ValueError) as exc:
            raise HTTPException(503, "Catalogue indisponible") from exc

    def dataset(key: str) -> object:
        path = catalogue().data.get(key)
        if path is None or path != f"{key}.json":
            raise HTTPException(503, "Données non publiées")
        try:
            return json.loads((root / path).read_bytes())
        except (OSError, ValueError) as exc:
            raise HTTPException(503, "Données indisponibles") from exc

    @lru_cache(maxsize=16)
    def session(identifier: str) -> Policy:
        asset = catalogue().models[identifier].standard
        path = root / asset.path
        data = path.read_bytes()
        if len(data) != asset.bytes or sha256(data).hexdigest() != asset.sha256:
            raise ValueError("Invalid model fingerprint")
        return Policy(data)

    @app.get("/health")
    def health() -> dict[str, str]:
        result = {"status": "ok", "rules_version": catalogue().rules_version}
        if re.fullmatch("[a-f0-9]{40}", revision):
            result["revision"] = revision
        return result

    @app.get("/models")
    def models() -> Catalogue:
        return catalogue()

    @app.get("/metrics")
    def metrics() -> dict[str, object]:
        return {
            "predictions_by_status": dict(counts),
            **{key: dataset(key) for key in ("training", "validation", "final")},
        }

    examples: list[dict[str, object]] = []
    try:
        source = dataset("prediction")
        examples.append(Features.model_validate(source, extra="ignore").model_dump())
    except (HTTPException, ValueError, KeyError):
        # A broken release must still expose health and structured errors.
        pass

    @app.post("/predict", description="Exemple M03 de collision évitable au pas 748.")
    def predict(features: Annotated[Features, Body(examples=examples)]) -> Result:
        manifest = catalogue()
        key = manifest.aliases.get(features.model_id, features.model_id)
        model = manifest.models.get(key)
        if model is None:
            raise HTTPException(404, "Modèle inconnu")
        try:
            values = session(key).predict(
                np.asarray(features.observation, dtype=np.float32)
            )[0]
            return Result(
                model_id=key,
                sha256=model.standard.sha256,
                rules_version=manifest.rules_version,
                observation_version=manifest.observation_version,
                action=action(values),
                q_values=(float(values[0]), float(values[1]), float(values[2])),
            )
        except Exception as exc:
            # Runtime errors include native exceptions from ONNX Runtime.
            raise HTTPException(503, "Inférence indisponible") from exc

    configured = os.getenv("SERPENTLAB_V2_ROOT")
    if configured or v2_root is not None or Path("resources/v2/live").is_dir():
        from .v2 import register

        register(app, v2_root or Path(configured or "resources/v2/live"), root, session)
    return app
