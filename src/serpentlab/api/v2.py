"""Stateless decision routes for the local CPU service."""

from collections.abc import Callable
from pathlib import Path
from time import perf_counter
from typing import Annotated

from fastapi import Body, FastAPI, HTTPException, Response

from serpentlab.game import Difficulty, Game
from serpentlab.inference.runtime import Policy

from .contract import Answer, Memory, Query, Search, Strict, resulting
from .decisions import (
    MODELS,
    RULES,
    SIGNATURE,
    Assets,
    Profile,
    create_actor,
    decide,
    width,
)


class Capability(Strict):
    available: bool
    model: str | None
    weights: str | None
    inputs: int | None
    memory: str


class Capabilities(Strict):
    contract: str
    rules: str
    version: str
    agents: dict[Profile, Capability]


def example() -> dict[str, object]:
    # Public development start only. The generator is never serialized.
    state = Game(Difficulty.MEDIUM, 40001).state
    return dict(
        contract="2.0",
        version=SIGNATURE,
        rules=RULES,
        step=1,
        session="detour",
        agent="T4-42-250016-Q07",
        level=Difficulty.MEDIUM.value,
        weights="0ab3679fe37f5873bb03063d9bafa02ffcaef14f743ff32e3cf3828958de1481",
        state=dict(
            width=15,
            height=15,
            steps=0,
            moves=0,
            end_reason=None,
            direction=0,
            target=state.target,
            since=0,
            score=0,
            body=state.body,
            obstacles=sorted(state.obstacles),
        ),
        memory=Memory.empty().model_dump(),
    )


def register(
    app: FastAPI, root: Path, public: Path, legacy: Callable[[str], Policy]
) -> None:
    assets = Assets(root, public, legacy)

    @app.get("/v2/agents", tags=["V2"])
    def agents() -> Capabilities:
        """Profils disponibles sur le plateau officiel de 15 × 15."""
        entries: dict[Profile, Capability] = {}
        for name, model in MODELS.items():
            digest = None
            try:
                digest = assets.digest(name)
                assets.policy(name)
                available = True
            except Exception:
                available = False
            entries[name] = Capability(
                available=available,
                model=model,
                weights=digest,
                inputs=width(name) if model else None,
                memory={"A6": "visits", "Q07": "route-retry", "D0": "route"}.get(
                    name.split("-")[-1], "none"
                ),
            )
        return Capabilities(
            contract="2.0", rules=RULES, version=SIGNATURE, agents=entries
        )

    @app.post(
        "/v2/decide",
        tags=["V2"],
        responses={
            413: {"description": "Corps supérieur à 192 Kio"},
            422: {"description": "État, mémoire ou version incompatibles"},
            429: {"description": "Deux décisions en cours"},
            503: {"description": "Profil indisponible"},
        },
    )
    def decision(
        query: Annotated[Query, Body(examples=[example()])], response: Response
    ) -> Answer:
        """Calcul sans session. Exemple au départ de Détour, niveau moyen."""
        start = perf_counter()
        name = query.agent
        try:
            if assets.digest(name) != query.weights:
                raise HTTPException(422, "Empreinte incompatible")
            view = query.state.view(query.level)
            actor = create_actor(name, view, assets.policy(name))
            query.restore(actor, view)
            out = decide(actor, view, width(name))
            d = out.choice
            result = Answer(
                **query.model_dump(exclude={"state", "memory"}),
                raw=d.raw,
                action=d.turn,
                cause=d.cause,
                reason=out.reason,
                trigger=out.trigger,
                invalid=out.invalid,
                plan=out.plan,
                q_values=out.q,
                q_order=("straight", "left", "right") if out.q else None,
                search=Search(
                    states=d.states,
                    depth=d.depth,
                    limited=d.limited,
                    repeat=d.repeat,
                    extra=out.extra,
                ),
                memory=resulting(actor, view, out),
            )
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(503, "Profil indisponible") from exc
        response.headers["Server-Timing"] = (
            f"decision;dur={(perf_counter() - start) * 1e3:.3f}"
        )
        return result

    # FastAPI strips nulls while serializing OpenAPI. The explicit terminal
    # sentinel is mandatory even for a live board. Restore it in both examples.
    media = app.openapi()["paths"]["/v2/decide"]["post"]["requestBody"]["content"][
        "application/json"
    ]
    sample = media["schema"]["examples"][0]
    sample["state"]["end_reason"] = None
    media["example"] = sample
