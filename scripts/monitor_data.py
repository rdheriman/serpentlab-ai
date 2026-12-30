"""Evidence and decision rules for the published V1. No network access."""

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path
from statistics import mean, median
from typing import Any, cast

from public_api import DATA, read
from release import digest, require

GIT = "2df8e53082e26170fd52ec071a404de3451a9e7c"
HUB = "247d301b08caa7ab73a8e6f5ced866f00a39b74f"
DEPLOY = "dep-dcqct5bl550s73bd0710"
BEST = "best-11000"
MODEL = "43598a4fbd2ee8a2384dcd36bad8d42d3775707efd20369dcbe696c067d47017"
REPO = "https://github.com/rdheriman/serpentlab-ai"
RUN = REPO + "/actions/runs/52720357110"
SPACE = "rdherimanana/serpentlab-ai"
ORIGIN = "https://rdherimanana-serpentlab-ai.static.hf.space"
API = "https://serpentlab-api-91vi.onrender.com"
M06 = Path("runs/m06")
PUB = M06 / "publication"
M07 = Path("runs/m07")
OUT = Path("runs/m07bis")
OK, BAD, DOWN, NA = "Conforme", "Bloqué", "Dégradé", "Non vérifié"
REVIEW = "À examiner"
ARCHIVE, SCIENCE, LIVE = "Preuves M06", "Résultats M03", "Contrôle public M07"
LEVELS = ("0x1", "8x1", "4x3")


@dataclass(frozen=True)
class Check:
    scope: str
    name: str
    expected: str
    result: str
    source: str
    verdict: str = OK


def verdict(rows: list[Check]) -> str:
    states = {r.verdict for r in rows}
    if BAD in states:
        return BAD
    if DOWN in states:
        space = any(r.name == "Parcours autonome" and r.verdict == OK for r in rows)
        return DOWN if space else NA
    if NA in states:
        return NA
    if REVIEW in states:
        return REVIEW
    return OK if states == {OK} else NA


def load(path: Path) -> Any:
    return json.loads(path.read_bytes())


def finite(x: object) -> bool:
    return type(x) in (int, float) and isinstance(x, (float, int)) and math.isfinite(x)


def compare(row: dict[str, Any], cat: dict[str, Any]) -> tuple[bool, float]:
    key, web, api = row["id"], row["web"], row["render"]
    a = cast(list[float], web["q"])
    b = cast(list[float], api["q_values"])
    require(
        type(a) is list
        and type(b) is list
        and len(a) == len(b) == 3
        and all(finite(x) for x in a + b),
        "Q",
    )
    errors = [abs(x - y) for x, y in zip(a, b, strict=True)]
    same = (
        key == api["model_id"] == cat["models"][key]["model_id"]
        and api["sha256"] == cat["models"][key]["standard"]["sha256"]
        and all(api[k] == cat[k] for k in ("rules_version", "observation_version"))
        and type(web["action"]) is type(api["action"]) is int
        and web["action"] == api["action"] == a.index(max(a)) == b.index(max(b))
        and all(e <= 1e-5 + 1e-5 * abs(q) for e, q in zip(errors, b, strict=True))
    )
    return same, max(errors)


def parity(
    groups: list[list[dict[str, Any]]], cat: dict[str, Any]
) -> tuple[int, float]:
    require(len(groups) == 2 and len(cat["models"]) == 10, "Coverage")
    errors: list[float] = []
    failures = 0
    for group in groups:
        require(
            len(group) == 10 and {r["id"] for r in group} == set(cat["models"]), "IDs"
        )
        for row in group:
            same, error = compare(row, cat)
            failures += int(not same)
            errors.append(error)
    return failures, max(errors)


def latency(raw: dict[str, Any]) -> dict[str, Any]:
    require(
        raw["sha"] == raw["response"]["revision"] == GIT
        and raw["service"] == API
        and raw["origin"] == ORIGIN
        and raw["response"]["status"] == "ok",
        "Version",
    )
    warm: list[float] = raw["warm_ms"]
    require(
        type(warm) is list
        and len(warm) == raw["n"] == 20
        and raw["errors"] == []
        and all(finite(x) and x > 0 for x in [*warm, raw["health_ms"], raw["first_ms"]])
        and raw["health"] == [[200, raw["health_ms"]]],
        "Samples",
    )
    # Empirical nearest rank, no interpolation.
    mid, p95 = median(warm), sorted(warm)[math.ceil(0.95 * len(warm)) - 1]
    require((mid, p95) == (raw["median_ms"], raw["p95_ms"]), "Quantiles")
    require(
        (
            round(raw["health_ms"] / 1000, 2),
            round(raw["first_ms"]),
            round(mid),
            round(p95),
        )
        == (22.88, 976, 573, 1350),
        "Report",
    )
    return {
        "health_ms": raw["health_ms"],
        "first_ms": raw["first_ms"],
        "n": len(warm),
        "median_ms": mid,
        "p95_ms": p95,
        "errors": 0,
    }


def figures() -> dict[str, Any]:
    validation = read("validation")
    means: dict[int, float] = {}
    for row in validation:
        scores = row["scores"]
        require(
            row["per_level"] == 30
            and set(scores) == set(LEVELS)
            and all(len(scores[k]) == 30 for k in LEVELS),
            "Validation",
        )
        value = mean(mean(scores[k]) for k in LEVELS)
        require(math.isclose(value, row["mean"]), "Mean")
        means[row["milestone"]] = value
    require(
        max(means, key=lambda k: means[k]) == 11000 and max(means) == 12000, "Selection"
    )
    final = read("final")
    results: dict[str, float] = {}
    for key in (BEST, "g12000", "historical-24000", "uniform"):
        agent = final["agents"][key]
        require(
            agent["overall"]["count"] == 300
            and all(agent["levels"][k]["count"] == 100 for k in LEVELS),
            "Sample",
        )
        score = mean(agent["levels"][k]["mean"] for k in LEVELS)
        require(
            math.isclose(score, agent["balanced_mean"])
            and math.isclose(score, agent["overall"]["mean"]),
            "Score",
        )
        results[key] = score
    paired = final["paired_best_minus_last"]["balanced"]
    delta = results[BEST] - results["g12000"]
    reasons = final["agents"][BEST]["overall"]["reasons"]
    require(
        math.isclose(delta, paired["mean_difference"])
        and [round(x, 2) for x in [*results.values(), delta, *paired["ci95"]]]
        == [31.11, 29.33, 9.28, 0.08, 1.78, 0.53, 3.06],
        "Final",
    )
    require(
        sum(reasons.values()) == 300
        and reasons["self_collision"] == 258
        and set(reasons) == {"obstacle", "self_collision", "out_of_bounds"},
        "Outcomes",
    )
    episodes = sum(read("training")["completed"].values())
    require(episodes == 12002, "Campaign")
    return {
        "validation": {str(k): means[k] for k in (11000, 12000)},
        "final": results,
        "difference": delta,
        "ci95": paired["ci95"],
        "collisions": reasons["self_collision"],
        "wins": 0,
        "episodes": episodes,
    }


def v1() -> str:
    path = DATA.with_suffix(".sha256")
    require(
        digest(path)
        == "1d6e2bb72005deacf0d72b35f60205f690099f304d527d2e453c27bb1706a40a",
        "Manifest",
    )
    files = {n: h for h, n in (s.split("  ") for s in path.read_text().splitlines())}
    require(
        len(files) == 25
        and set(files)
        == {p.relative_to(DATA).as_posix() for p in DATA.rglob("*") if p.is_file()}
        and all(digest(DATA / n) == h for n, h in files.items()),
        "V1",
    )
    cat = read("catalogue")
    require(
        cat["aliases"]["best"] == BEST
        and files["models/best-11000.onnx"]
        == cat["models"][BEST]["standard"]["sha256"]
        == MODEL,
        "G11000",
    )
    return "25 fichiers intacts · G11000 · " + MODEL


def archive() -> str:
    index = M06 / "PREUVES.sha256"
    require(
        digest(index)
        == "3e213bf4e27fc9d7ed0fdb29293f3e3f3443a8f89094d2482d74a0f48901c7bd",
        "Index M06",
    )
    entries = index.read_text().splitlines()
    for entry in entries:
        h, name = entry.split("  ", 1)
        require(digest(M06 / name) == h, "M06")
    return f"{len(entries)} empreintes conformes"


def versions() -> str:
    record = load(PUB / "deployment.json")
    report = (M06 / "RAPPORT.md").read_text()
    run = load(M06 / "production-run.json")
    live = load(PUB / "render-final.json")[0]
    released = load(PUB / "restauration/release.json")
    require(
        all(s in report for s in (GIT, HUB, DEPLOY, MODEL, RUN))
        and GIT
        == run["headSha"]
        == record["sha"]
        == live["commit"]["id"]
        == released["commit"]
        and live["id"] == record["render_deploy"] == DEPLOY
        and live["status"] == "live"
        and record["space_revision"] == HUB
        and record["space"] == SPACE
        and record["site_sha256"] == digest(PUB / "site.tar.gz")
        and record["api"] == API
        and record["origin"] == ORIGIN
        and run["url"] == RUN
        and run["conclusion"] == "success"
        and run["event"] == "workflow_dispatch"
        and len(run["jobs"]) == 6
        and all(j["conclusion"] == "success" for j in run["jobs"]),
        "Release",
    )
    return f"Git {GIT} · Space {HUB} · Render {DEPLOY} · 6 succès"


def pilot() -> str:
    paths = {
        "dvc.lock": Path("dvc.lock"),
        "outputs/pilot/plan.json": Path("outputs/pilot/plan.json"),
        "outputs/pilot/result.json": M06 / "pilote.json",
    }
    hashes = {
        n: h
        for h, n in (
            s.split("  ") for s in (M06 / "dvc.sha256").read_text().splitlines()
        )
    }
    require({n: digest(p) for n, p in paths.items()} == hashes, "DVC")
    log = (M06 / "pilote.log").read_text()
    require(
        all(
            log.count(f"Stage '{name}' didn't change, skipping") >= 2
            for name in ("prepare", "train")
        )
        and log.rstrip().endswith("{}"),
        "Repro",
    )
    p = load(M06 / "pilote.json")
    require(
        [p[k] for k in ("episodes", "moves", "transitions", "updates")]
        == [100, 3964, 4064, 760],
        "Pilot",
    )
    return (
        "100 épisodes · 3 964 déplacements · 4 064 transitions · 760 mises à jour. "
        "Préparation et entraînement ignorés au second passage."
    )


def tracking() -> str:
    saved = Path("runs/m05/preuves")
    flow = load(saved / "pilote-mlflow.json")
    result = load(M06 / "pilote.json")
    require(
        result == load(saved / "pilote.json")
        and flow["status"] == "FINISHED"
        and flow["points"] == 53
        and flow["training_steps"] == [4064]
        and all(
            flow["metrics"]["train." + key] == result[key]
            for key in ("episodes", "moves", "transitions", "updates", "loss")
        )
        and "MLflow FINISHED, 53 mesures" in (M06 / "controle-pilote.log").read_text(),
        "Tracking",
    )
    return (
        "FINISHED · 53 points. Trace M05 concordante avec le résultat et le relevé M06."
    )


def archived_parity() -> str:
    one = load(PUB / "api-browser.json")
    two = load(M06 / "parite-complement.json")
    cat = read("catalogue")
    ids = set(cat["models"])
    rows = one["comparisons"]
    require(
        two["sha"] == GIT
        and one == load(M06 / "api-browser.json")
        and one["step"] == 174
        and two["sample"] == read("prediction")
        and len(one["observation"]) == 57
        and one["observation"] != two["sample"]["observation"]
        and all(
            len(g) == 10 and {r["id"] for r in g} == ids for g in (rows, two["result"])
        ),
        "Coverage",
    )
    require(
        all(
            len(r["errors"]) == 3
            and r["action"] in range(3)
            and all(finite(e) and 0 <= e <= 1e-5 for e in r["errors"])
            for r in rows
        ),
        "Q",
    )
    pairs = [compare(r, cat) for r in two["result"]]
    peak = max(max(e for r in rows for e in r["errors"]), max(e for _, e in pairs))
    require(all(ok for ok, _ in pairs) and peak == two["combinedMaxQ"], "Parity")
    return (
        f"20 cas · écart maximal {peak:.9g}. Pas 174, écarts archivés uniquement. "
        "Pas 748, valeurs brutes revérifiées."
    )


def local_checks(rows: list[Check], facts: dict[str, Any]) -> None:
    def scores() -> str:
        facts["scores"] = figures()
        return (
            "90 parties par jalon puis 300 par agent, sans rejeu. Voir les résultats."
        )

    def timings() -> str:
        before = (PUB / "avant-reveil.log").read_text()
        after = (PUB / "apres-reveil.log").read_text()
        require(
            "0 []" in before
            and "finished server" in before
            and "RUNNING" in after
            and "started server" in after,
            "Sleep",
        )
        data = latency(load(PUB / "latences.json"))
        facts["http_m06"] = data
        return (
            "Réveil 22,88 s · première prédiction 976 ms · médiane 573 ms · "
            "P95 1 350 ms · 0 erreur. 20 requêtes HTTPS successives, P95 au rang 19."
        )

    def ci() -> str:
        data = load(PUB / "parity.json")
        require(
            sum(item["count"] for item in data) == 6396
            and all(item["different"] == item["outside"] == 0 for item in data),
            "CI",
        )
        return "6 396 décisions Python et Chromium · 0 divergence"

    checks = [
        (
            SCIENCE,
            "Inventaire V1",
            "25 SHA-256 et empreinte G11000",
            "artifacts/m03/v1.sha256",
            v1,
        ),
        (
            SCIENCE,
            "Sélection et test",
            "3 niveaux équipondérés · G11000",
            "V1 · training, validation et final.json",
            scores,
        ),
        (
            ARCHIVE,
            "Intégrité M06",
            "Inventaire figé",
            "runs/m06/PREUVES.sha256",
            archive,
        ),
        (
            ARCHIVE,
            "Publication nº 13",
            "Git, Hub et reçu Render concordants",
            "RAPPORT.md · deployment.json · production-run.json · render-final.json",
            versions,
        ),
        (
            ARCHIVE,
            "Pilote DVC",
            "100 épisodes · seconde reproduction sans calcul",
            "dvc.lock · M06/dvc.sha256 et pilote.log",
            pilot,
        ),
        (
            ARCHIVE,
            "Expérience MLflow",
            "53 points · exécution terminée",
            "M05/pilote-mlflow.json · M06/controle-pilote.log",
            tracking,
        ),
        (
            ARCHIVE,
            "Parité en CI",
            "6 396 décisions conformes",
            "publication/parity.json",
            ci,
        ),
        (
            ARCHIVE,
            "Parité publique M06",
            "10 modèles × 2 observations",
            "api-browser.json · parite-complement.json",
            archived_parity,
        ),
        (
            ARCHIVE,
            "Chronométrage client M06",
            "Veille constatée, 1 + 1 + 20 mesures",
            "publication/latences.json · avant-reveil.log · apres-reveil.log",
            timings,
        ),
    ]
    for scope, name, expected, source, fn in checks:
        status = OK
        try:
            result = fn()
        except OSError:
            status, result = NA, "Source locale indisponible"
        except (ValueError, KeyError, TypeError, IndexError, OverflowError):
            status, result = BAD, "Preuve incohérente ou illisible"
        rows.append(Check(scope, name, expected, result, source, status))


def revision(value: object) -> str:
    return (
        value
        if isinstance(value, str) and re.fullmatch("[a-f0-9]{40}", value)
        else "Absente ou invalide"
    )
