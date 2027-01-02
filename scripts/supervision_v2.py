"""One-shot check against an extracted, independently archived Actions receipt."""

import argparse
import json
import re
import subprocess
import time
from pathlib import Path
from typing import Any

from monitor_data import API, ORIGIN, REPO, SPACE, revision
from monitor_live import health, hub, repository, surface
from monitor_main import changes_since, scope
from public_api import Service
from release import digest, require


def ancestry(sha: str) -> dict[str, str]:
    try:
        tip = repository()
    except (ValueError, OSError, subprocess.SubprocessError):
        return {"main": "inconnu", "écart": "non vérifié"}
    result = {"main": tip, "écart": "aucun"}
    if tip != sha:
        try:
            _, other = scope(changes_since(sha, tip))
            result["écart"] = "applicatif" if other else "documentation et outils"
        except (ValueError, OSError, subprocess.SubprocessError):
            result["écart"] = "filiation non vérifiée"
    return result


def check(receipt: Path, report: dict[str, Any]) -> None:
    record = json.loads(receipt.read_bytes())
    sha, parent = revision(record["sha"]), revision(record["space_revision"])
    report.update(publication=sha, **ancestry(sha))
    require(
        record["origin"] == ORIGIN
        and record["space"] == SPACE
        and record["api"] == API
        and record["repository"] == REPO
        and re.fullmatch(
            re.escape(REPO) + r"/actions/runs/[1-9]\d*", record["pipeline"]
        )
        and re.fullmatch(r"dep-[a-z0-9]+", record["render_deploy"]),
        "Reçu invalide",
    )
    report.update(space=hub(), render_reçu=record["render_deploy"])
    require(report["space"] == parent, "Révision du Space différente")
    manifest = receipt.with_name("release.json")
    require(digest(manifest) == record["manifest_sha256"], "Archive altérée")
    served = surface(ORIGIN + "/release.json")
    require(
        served == json.loads(manifest.read_bytes())
        and served["commit"] == sha
        and served["origin"] == ORIGIN
        and served["space"] == SPACE
        and all(
            served["config"][k] == record[k]
            for k in ("api", "apiV2", "repository", "pipeline")
        )
        and served["config"]["apiV2"] == API + "/v2/decide",
        "Site différent",
    )
    start = time.monotonic()
    status = health()
    report["attente_ms"] = round((time.monotonic() - start) * 1000)
    if status is None:
        raise TimeoutError
    report["api"] = status.get("revision")
    caps = json.loads(Path("resources/v2/capabilities.json").read_bytes())
    service = Service(API, ORIGIN, sha)
    require(
        report["api"] == sha and status["rules_version"] == caps["rules"], "Version API"
    )
    require(service.call("/v2/agents") == caps, "Profils ou modèles différents")
    report["prediction_ms"] = round(service.prediction())
    report["statut"] = "conforme"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    facts: dict[str, Any] = {}
    try:
        check(parser.parse_args().receipt, facts)
    except (KeyError, OSError, TypeError, json.JSONDecodeError) as error:
        facts.update(statut="non vérifié", cause=type(error).__name__)
    except ValueError as error:
        facts.update(statut="divergence", cause=str(error))
    print(json.dumps(facts, ensure_ascii=False))
    raise SystemExit(
        0
        if facts["statut"] == "conforme"
        and facts["écart"] in ("aucun", "documentation et outils")
        else 1
    )
