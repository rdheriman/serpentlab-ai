"""Assemble only the reviewed, public M07 evidence. Never contact a service."""

import csv
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from monitor_data import (
    API,
    BEST,
    GIT,
    M06,
    M07,
    MODEL,
    OK,
    ORIGIN,
    OUT,
    PUB,
    REPO,
    RUN,
    SPACE,
    latency,
    load,
)
from monitor_report import render
from public_api import read, verify_prediction
from release import digest, require
from supervision import collect

PUBLIC = M07 / "public"
DEST = OUT / "delivery"


def save(path: Path, value: object) -> None:
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    )


def pilot(folder: Path) -> None:
    flow = load(Path("runs/m05/preuves/pilote-mlflow.json"))
    keys = ("episodes", "moves", "transitions", "updates", "loss")
    save(
        folder / "mlflow.json",
        {
            "source": "Extrait MLflow M05. Résultat identique au pilote M06.",
            "controle_m06": (M06 / "controle-pilote.log").read_text().splitlines()[0],
            **{
                k: flow[k]
                for k in ("status", "points", "training_steps", "validation_steps")
            },
            "metrics": {
                k: flow["metrics"][k] for k in ("train." + key for key in keys)
            },
        },
    )
    recorded = "\n".join((M06 / "pilote.log").read_text().splitlines()[-7:]) + "\n"
    dry = (M07 / "dvc-verifie.log").read_text()
    require(
        dry.splitlines() == recorded.splitlines()[3:] + recorded.splitlines()[:6],
        "Dry run",
    )
    (folder / "dvc.txt").write_text(
        "Pilote de 100 épisodes · source M06/dvc.sha256\n"
        + (M06 / "dvc.sha256").read_text()
        + "\nFin du journal M06/pilote.log · seconde reproduction\n"
        + recorded
        + "\nM07 · copie isolée, sorties du pilote M06 et cache local correspondant.\n"
        "Empreintes, dvc status --json, dvc repro --dry, empreintes.\n"
        "Les deux étapes sont à jour. Aucun nouvel entraînement.\n" + dry
    )


def comparisons(folder: Path, facts: dict[str, Any]) -> None:
    parity = facts["parity"]
    require(parity["divergences"] == 0 and len(parity["rows"]) == 20, "Parity")
    with (folder / "parite.csv").open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            (
                "pas",
                "modele",
                "action",
                "web0",
                "web1",
                "web2",
                "api0",
                "api1",
                "api2",
                "ecart_max",
            )
        )
        for r in parity["rows"]:
            writer.writerow(
                [r["step"], r["model"], r["action"], *r["web"], *r["api"], r["max_q"]]
            )
    raw = load(PUB / "latences.json")
    save(
        folder / "latences-m06.json",
        {
            "source": "M06 · HTTPS séquentiel · une connexion par appel · P95 rang 19",
            "git": GIT,
            "warm_ms": raw["warm_ms"],
            **latency(raw),
        },
    )
    sample, result = read("prediction"), load(M07 / "exemple.json")
    verify_prediction(result)
    save(folder / "requete.json", {k: sample[k] for k in ("model_id", "observation")})
    save(
        folder / "reponse.json",
        {
            k: result[k]
            for k in (
                "model_id",
                "sha256",
                "rules_version",
                "observation_version",
                "action",
                "q_values",
            )
        },
    )
    backup = load(M07 / "secours.json")
    require(
        backup
        == dict(
            source="Archives M06 sur boucle locale",
            docker=200,
            model=BEST,
            sha256=MODEL,
            step=174,
            action=0,
            agreement=True,
            offline_until=180,
            external=0,
        ),
        "Backup",
    )
    save(folder / "secours.json", backup)


def prepare(dest: Path) -> None:
    folder = dest / "annexes"
    folder.mkdir(parents=True)
    report = load(PUBLIC / "rapport.json")
    offline = collect(False, OUT)
    require(
        offline["archives"] == OK
        and report["reference"] == offline["reference"]
        and report["mode"] == "public"
        and report["verdict"] == OK
        and len(report["checks"]) == 25
        and all(c["verdict"] == OK for c in report["checks"])
        and render(report) == (PUBLIC / "rapport.html").read_text(),
        "Report",
    )
    pilot(folder)
    comparisons(folder, report["facts"])
    index = Path(__file__).with_suffix(".html").read_text()
    for name, url in dict(
        REPO=REPO, GIT=GIT, API=API, RUN=RUN, ORIGIN=ORIGIN, SPACE=SPACE
    ).items():
        index = index.replace("@@" + name + "@@", url)
    require("@@" not in index, "Template")
    (dest / "index.html").write_text(index)
    copies = {
        dest / "01-architecture.png": OUT / "architecture.png",
        dest / "02-actions-13.png": M06 / "actions-publication.png",
        folder / "architecture.svg": Path("docs/architecture.svg"),
        folder / "demo.md": Path("docs/demonstration.md"),
        folder / "accord-integre-m06.png": M06 / "captures/accord-integre.png",
        folder / "parite-ci.json": PUB / "parity.json",
        folder / "supervision.png": M07 / "controles/public-rapport-1280.png",
        folder / "secours.png": M07 / "secours.png",
        folder / "supervision.html": PUBLIC / "rapport.html",
        folder / "supervision.json": PUBLIC / "rapport.json",
    }
    for name in ("swagger", "space", "accord", "panne-locale", "detour", "reprise"):
        copies[folder / (name + ".png")] = PUBLIC / (name + ".png")
    for target, source in copies.items():
        require(not source.is_symlink(), "Link")
        target.write_bytes(source.read_bytes())
    entries: list[str] = []
    for file in sorted(dest.rglob("*")):
        if not file.is_file():
            continue
        if file.suffix != ".png":
            require(
                not re.search(
                    r"(?i)(?:/home/|/tmp/|file:/{2}|bearer\s|authorization:|set-cookie:|"
                    r"gh[pousr]_|hf_[a-z0-9]{16}|github_pat_|api\.render\.com/deploy|"
                    r"run_id|player_id|private key)",
                    file.read_text(),
                ),
                "Unexpected content",
            )
        entries.append(f"{digest(file)}  {file.relative_to(dest)}\n")
    (dest / "SHA256SUMS").write_text("".join(entries))


def main() -> None:
    with TemporaryDirectory(dir=OUT) as tmp:
        new = Path(tmp) / "delivery"
        prepare(new)
        if DEST.exists():
            require(
                not DEST.is_symlink()
                and not any(p.is_symlink() for p in DEST.rglob("*")),
                "Link",
            )
            require(
                {p.relative_to(DEST) for p in DEST.rglob("*")}
                <= {p.relative_to(new) for p in new.rglob("*")},
                "Additional files in delivery. Use a clean directory.",
            )
        archive = Path(tmp) / "SerpentLab-AI-M07-bis.zip"
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as bundle:
            for file in sorted(new.rglob("*")):
                if file.is_file():
                    name = file.relative_to(tmp)
                    bundle.writestr(
                        ZipInfo(name.as_posix()), file.read_bytes(), ZIP_DEFLATED
                    )
                    target = OUT / name
                    target.parent.mkdir(exist_ok=True, parents=True)
                    file.replace(target)
        archive.replace(OUT / archive.name)
        print(DEST, digest(OUT / archive.name))


if __name__ == "__main__":
    main()
