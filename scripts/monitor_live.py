"""Explicit live probes. The endpoints are fixed and no credentials are used."""

import json
import os
import re
import signal
import subprocess
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from monitor_data import (
    API,
    BAD,
    BEST,
    DOWN,
    GIT,
    HUB,
    LIVE,
    MODEL,
    NA,
    OK,
    ORIGIN,
    PUB,
    REPO,
    RUN,
    SPACE,
    Check,
    compare,
    finite,
    parity,
    revision,
)
from monitor_main import main_check
from public_api import Service, fetch, read, verify_prediction
from release import require


def health(call: Callable[..., Any] = fetch) -> dict[str, Any] | None:
    """One retry. A real-time deadline includes DNS, TLS and body reads on Linux."""

    def expired(*_: object) -> None:
        raise TimeoutError

    previous = signal.signal(signal.SIGALRM, expired)
    try:
        deadline = time.monotonic() + 120
        signal.setitimer(signal.ITIMER_REAL, 120)
        for timeout in (5, 115):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            try:
                status, _, raw = call(API + "/health", timeout=min(remaining, timeout))
            except OSError:
                continue
            if status >= 500 or status in (408, 429):
                continue
            require(status == 200, "Health")
            payload: dict[str, Any] = json.loads(raw)
            require(type(payload) is dict and payload.get("status") == "ok", "Health")
            return payload
        return None
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def repository() -> str:
    ref = "refs/heads/main"
    result = subprocess.run(
        ["git", "ls-remote", "--exit-code", REPO, ref],
        env={"GIT_TERMINAL_PROMPT": "0", "PATH": os.environ["PATH"]},
        capture_output=True,
        timeout=30,
        check=True,
        text=True,
    )
    sha, _, name = result.stdout.removesuffix("\n").partition("\t")
    require(name == ref and revision(sha) == sha, "Invalid main ref")
    return sha


def surface(url: str) -> dict[str, Any]:
    status, _, body = fetch(url, timeout=35)
    require(status == 200, "HTTP")
    data = json.loads(body)
    require(isinstance(data, dict), "JSON")
    return data


def hub() -> str:
    info = surface("https://huggingface.co/api/spaces/" + SPACE)
    require(
        info["id"] == SPACE
        and info["host"].rstrip("/") == ORIGIN
        and info["sdk"] == "static"
        and info["private"] is False,
        "Space",
    )
    return revision(info["sha"])


def site() -> str:
    manifest = surface(ORIGIN + "/release.json")
    require(
        manifest["space"] == SPACE
        and manifest["origin"] == ORIGIN
        and manifest["config"] == {"api": API, "repository": REPO, "pipeline": RUN}
        and manifest["files"]["m03/models/best-11000.onnx"] == MODEL,
        "Site",
    )
    return revision(manifest["commit"])


def public_versions(rows: list[Check]) -> str | None:
    try:
        tip = repository()
    except (OSError, subprocess.SubprocessError, ValueError):
        tip = None
    rows.append(main_check(tip))
    for name, expected, src, probe in [
        ("Hugging Face · révision", HUB, "https://huggingface.co/spaces/" + SPACE, hub),
        ("Application · commit", GIT, ORIGIN + "/release.json", site),
    ]:
        try:
            result = probe()
            state = OK if result == expected else BAD
        except (OSError, subprocess.SubprocessError):
            state, result = NA, "Lecture impossible"
        except (ValueError, TypeError, KeyError, AttributeError):
            state, result = BAD, "Réponse ou manifeste non conforme"
        rows.append(Check(LIVE, name, expected, result, src, state))
    return tip


def api_checks(rows: list[Check], facts: dict[str, Any]) -> bool:
    cat = read("catalogue")
    service = Service(API, ORIGIN, GIT)

    def skipped() -> bool:
        rows.append(
            Check(
                LIVE,
                "Contrat et prédiction API",
                "Catalogue, métriques, documentation, prédiction et CORS",
                "Non exécutés après le contrôle de santé",
                "/models · /metrics · /docs · /openapi.json · /predict",
                NA,
            )
        )
        return False

    try:
        data = health()
        if data is None:
            rows.append(
                Check(
                    LIVE,
                    "API · disponibilité",
                    "Réponse exploitable",
                    "Indisponible après deux essais bornés à 120 s au total",
                    API + "/health",
                    DOWN,
                )
            )
            return skipped()
        actual = revision(data.get("revision"))
        status = (
            OK
            if actual == GIT and data.get("rules_version") == cat["rules_version"]
            else BAD
        )
        rows.append(
            Check(
                LIVE,
                "API · commit et règles",
                GIT + " · " + cat["rules_version"],
                actual
                + (
                    " · règles conformes"
                    if data.get("rules_version") == cat["rules_version"]
                    else " · règles incompatibles"
                ),
                API + "/health",
                status,
            )
        )
        if status != OK:
            return skipped()
    except (TypeError, ValueError, KeyError, OverflowError):
        rows.append(
            Check(
                LIVE,
                "API · disponibilité",
                "JSON valide et version attendue",
                "Corps ou état invalide",
                API + "/health",
                BAD,
            )
        )
        return skipped()

    def models() -> str:
        payload = service.call("/models")
        for k in (
            "schema_version",
            "rules_version",
            "observation_version",
            "aliases",
            "data",
        ):
            require(payload[k] == cat[k], "Catalogue")
        require(payload["models"].keys() == cat["models"].keys(), "Inventory")
        for key, model in cat["models"].items():
            for field in (
                "model_id",
                "standard",
                "milestone",
                "episodes",
                "transitions",
            ):
                require(payload["models"][key][field] == model[field], "Model")
        return "10 modèles · " + MODEL

    def prediction() -> str:
        sample = read("prediction")
        result = service.call(
            "/predict", {k: sample[k] for k in ("model_id", "observation")}
        )
        verify_prediction(result)
        require(
            type(result["action"]) is int
            and all(finite(q) for q in result["q_values"]),
            "Q",
        )
        facts["prediction"] = {
            "model_id": BEST,
            "action": result["action"],
            "q_values": result["q_values"],
        }
        return f"G11000 · action {result['action']} · 3 Q conformes"

    def metrics() -> str:
        payload = service.call("/metrics")
        for name in ("training", "validation", "final"):
            require(payload[name] == read(name), "Metrics")
        counts: dict[str, int] = payload["predictions_by_status"]
        require(
            type(counts) is dict
            and all(
                re.fullmatch("[1-5][0-9]{2}", k) and type(v) is int and v >= 0
                for k, v in counts.items()
            ),
            "Counters",
        )
        facts["predictions_by_status"] = counts
        return "Séries M03 identiques · compteurs du processus " + (
            ", ".join(f"HTTP {k} × {v}" for k, v in sorted(counts.items())) or "vides"
        )

    def cors() -> str:
        service.call("/predict", preflight=True)
        service.call(
            "/predict", preflight=True, origin="https://refused.invalid", status=400
        )
        return "200 depuis le Space · 400 depuis une origine tierce"

    def documentation() -> str:
        require(b"swagger" in service.call("/docs").lower(), "Swagger")
        schema = service.call("/openapi.json")
        require(
            schema["info"]["title"] == "SerpentLab AI"
            and "post" in schema["paths"]["/predict"]
            and all(
                "get" in schema["paths"][k] for k in ("/health", "/metrics", "/models")
            ),
            "OpenAPI",
        )
        return "Swagger et 4 routes documentées"

    success = True
    for name, expected, path, fn in [
        ("Catalogue", "10 identités et empreintes V1", "/models", models),
        ("POST de référence", "Pas 748 · action 2 et Q M03", "/predict", prediction),
        (
            "Métriques exposées",
            "3 jeux figés et compteurs par statut",
            "/metrics",
            metrics,
        ),
        (
            "Contrat HTTP",
            "Swagger et schéma OpenAPI",
            "/docs · /openapi.json",
            documentation,
        ),
        (
            "CORS · OPTIONS",
            "Origine effective acceptée, témoin refusé",
            "/predict",
            cors,
        ),
    ]:
        result, state = "Non exécuté", NA
        for attempt in range(2):
            try:
                result, state = fn(), OK
                break
            except (
                ValueError,
                TypeError,
                KeyError,
                IndexError,
                OSError,
                AttributeError,
                OverflowError,
            ) as exc:
                unavailable = isinstance(exc, OSError) or re.fullmatch(
                    r"/[a-z.]+ HTTP (?:5\d\d|408|429)", str(exc)
                )
                if not unavailable:
                    result, state = "Contrat ou réponse invalide", BAD
                    break
                if attempt:
                    result, state = "Deux essais indisponibles", DOWN
        rows.append(Check(LIVE, name, expected, result, API + path, state))
        success = success and state == OK
    return success


def browser_checks(
    rows: list[Check], facts: dict[str, Any], out: Path, use_api: bool
) -> None:
    report: dict[str, Any] = {}
    error = NA
    try:
        proc = subprocess.run(
            [
                "node",
                "scripts/monitor.mjs",
                str(out.resolve()),
                "api" if use_api else "site",
            ],
            cwd="web",
            env={**os.environ, "SERPENTLAB_PUBLIC": ORIGIN},
            capture_output=True,
            check=True,
            text=True,
            timeout=350,
        )
        report = json.loads(proc.stdout)
        require(type(report) is dict, "Browser")
        error = BAD
    except subprocess.TimeoutExpired:
        error = BAD
    except (OSError, subprocess.SubprocessError, ValueError):
        report = {}

    def add(
        key: str, name: str, expected: str, source: str, enabled: bool = True
    ) -> None:
        state = NA if not enabled else OK if report.get(key) is True else error
        rows.append(
            Check(
                LIVE,
                name,
                expected,
                expected
                if state == OK
                else ("Non exécuté" if state == NA else "Échec du contrôle"),
                source,
                state,
            )
        )

    add(
        "embedded",
        "Space intégré",
        "Iframe active · pas 173 · ouest",
        "Chromium · Space public",
    )
    add(
        "direct",
        "Application directe",
        "G11000 vérifié · 173 pas · décision 174",
        ORIGIN,
        bool(report.get("embedded")),
    )
    add(
        "controls",
        "Parcours autonome",
        "4 vues · clavier et tactile émulé",
        "Chromium vierge · sans serveur local",
        bool(report.get("direct")),
    )
    attempted = use_api and bool(report.get("controls"))
    add(
        "decision",
        "Bouton API",
        "57 entrées · tout droit vers l’ouest · accord en pause",
        "Moyen · graine 20 000 · pas 174",
        attempted,
    )
    if attempted and "groups" in report:
        try:
            groups = report["groups"]
            obs = report["observation"]
            require(
                len(obs) == 57 and all(finite(x) and abs(x) <= 1 for x in obs),
                "Observation",
            )
            if (PUB / "api-browser.json").exists():
                require(
                    obs
                    == json.loads((PUB / "api-browser.json").read_bytes())[
                        "observation"
                    ],
                    "Fixture",
                )
            catalogue = read("catalogue")
            failures, peak = parity(groups, catalogue)
            state = BAD if failures else OK
            result = f"20 cas · {failures} divergence(s) · écart maximal {peak:.9g}"
            summary: dict[str, Any] = {
                "cases": 20,
                "max_q": peak,
                "divergences": failures,
            }
            facts["parity"] = summary
            if not failures:
                # Only numeric validation outputs and identifiers from the V1 catalogue.
                summary["rows"] = [
                    {
                        "step": step,
                        "model": r["id"],
                        "action": r["web"]["action"],
                        "web": r["web"]["q"],
                        "api": r["render"]["q_values"],
                        "max_q": compare(r, catalogue)[1],
                    }
                    for step, group in zip((174, 748), groups, strict=True)
                    for r in group
                ]
        except (TypeError, ValueError, KeyError, IndexError, OverflowError):
            state, result = BAD, "Couverture, observation ou valeurs Q invalides"
    else:
        state, result = (
            (BAD, "Comparaison interrompue")
            if report.get("decision")
            else (NA, "Non exécutée")
        )
    rows.append(
        Check(
            LIVE,
            "Parité publique M07",
            "10 modèles × 2 cas · 60 Q · atol = rtol = 10⁻⁵",
            result,
            "Chromium ONNX et Render · pas 174 et 748",
            state,
        )
    )
    add(
        "recovery",
        "Panne dans le navigateur",
        "Indisponibilité signalée · pas 180 atteint · nouvel accord",
        "Interception locale puis retrait en pause",
        "groups" in report,
    )
    add(
        "swagger",
        "Swagger affiché",
        "POST /predict visible",
        API + "/docs",
        bool(report.get("recovery")),
    )
