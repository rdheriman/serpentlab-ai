"""Generate an offline evidence report or explicitly probe the published release."""

import argparse
import json
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from monitor_data import (
    BAD,
    DEPLOY,
    DOWN,
    GIT,
    HUB,
    LIVE,
    MODEL,
    NA,
    OK,
    OUT,
    REVIEW,
    SCIENCE,
    Check,
    local_checks,
    verdict,
)
from monitor_live import api_checks, browser_checks, public_versions
from monitor_main import MAIN


def collect(public: bool, folder: Path) -> dict[str, Any]:
    rows: list[Check] = []
    facts: dict[str, Any] = {}
    local_checks(rows, facts)
    archive = verdict(rows)
    tip = None
    if public and not any(r.scope == SCIENCE and r.verdict != OK for r in rows):
        tip = public_versions(rows)
        ready = api_checks(rows, facts)
        browser_checks(rows, facts, folder, ready)
    else:
        rows.append(
            Check(
                LIVE,
                "État en ligne",
                "Parcours et versions du jour",
                "Non sollicité" if not public else "Référence V1 indisponible",
                "Commande explicite avec --public",
                NA,
            )
        )
    live = [r for r in rows if r.scope == LIVE]
    current = verdict(live)
    deployment = verdict([r for r in live if r.name != MAIN])
    state = verdict(rows)
    advice = {
        BAD: "Examiner les preuves et proposer le retour "
        "à la dernière paire vérifiée. Décision humaine, aucune restauration exécutée.",
        DOWN: "Utiliser le jeu autonome. Réessayer la vérification en pause plus tard.",
        NA: "Contrôle incomplet. Consulter les vérifications manquantes."
        if public
        else "Les archives ne prouvent pas la disponibilité actuelle.",
        REVIEW: "Des changements sur main sortent du périmètre documentaire. "
        "Examiner leur impact avant toute décision de publication.",
        OK: "Parcours vérifié sur la version de référence. Le contrôle est ponctuel.",
    }
    return {
        "mode": "public" if public else "archives",
        "generated_utc": datetime.now(UTC).isoformat(timespec="seconds"),
        "main": tip,
        "deployment": deployment,
        "reference": {
            "git": GIT,
            "space": HUB,
            "render_receipt": DEPLOY,
            "model": MODEL,
        },
        "verdict": state,
        "archives": archive,
        "public": current,
        "advice": advice[state],
        "checks": [asdict(row) for row in rows],
        "facts": facts,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--public", action="store_true", help="Contact public et Chromium"
    )
    args = parser.parse_args()
    folder = OUT / "public" if args.public else OUT
    folder.mkdir(exist_ok=True, parents=True)
    report = collect(args.public, folder)
    (folder / "rapport.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    )
    from monitor_report import render

    (folder / "rapport.html").write_text(render(report))
    print(folder / "rapport.html", report["verdict"])
    for row in report["checks"]:
        if row["verdict"] != OK:
            print(row["name"], row["verdict"], row["result"])
    if (report["verdict"] if args.public else report["archives"]) != OK:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
