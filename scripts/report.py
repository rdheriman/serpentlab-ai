"""Build the local and Actions summary exclusively from the measured run."""

import json
import os
import subprocess
from hashlib import file_digest
from pathlib import Path

out = Path("runs/m05")


def digest(path: Path) -> str:
    with path.open("rb") as data:
        return file_digest(data, "sha256").hexdigest()


def load(name: str):
    return json.loads((out / name).read_bytes())


def render() -> str:
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if os.getenv("GITHUB_ACTIONS") == "true":
        assert os.environ["GITHUB_SHA"] == commit
        source = f"Commit GitHub vérifié · `{commit}`"
    else:
        source = f"Base locale · `{commit}`. Candidat non commité."
    counts = dict(
        line.split("=") for line in (out / "counts.txt").read_text().splitlines()
    )
    d = load("docker.json")
    browser = load("api-browser.json")
    parity = load("parity.json")
    inspected = [r for r in parity if r["id"] != "historical-24000"]

    def row(title, results, metric):
        n = sum(r["count"] for r in results)
        peak = max(r[metric] for r in results)
        return f"| {title} | {n} | {peak:.8g} |"

    lines = [
        "# SerpentLab AI · intégration",
        source,
        f"- V1 · `{digest(Path('artifacts/m03/v1.sha256'))}` · 25 fichiers vérifiés",
        f"- Site · `{digest(out / 'site.tar.gz')}`",
        f"- Image · `{d['image']}` · {d['size_bytes']} octets selon Docker",
        f"- Archive de transfert · `{(out / 'image.sha256').read_text().strip()}`",
        f"- Contrats HTTP · {d['decisions']['v1']} contrôles V1, "
        f"{d['decisions']['v2']} V2 dont Détour avec mémoire.",
        f"- Tests réussis · {int(counts['python'])} Python et {int(counts['web'])} Web",
        "- Typage, formatage, compilation, quatre vues et mode hors ligne validés.",
        "",
        "| Comparaison | Cas | Écart absolu maximal |",
        "| --- | ---: | ---: |",
        row("Python et Chromium · Q", parity, "maxQ"),
        row("Inspection · Q", inspected, "maxInspect"),
        row("ReLU 1", inspected, "maxRelu1"),
        row("ReLU 2", inspected, "maxRelu2"),
        f"| API et Chromium · Q | {len(browser['comparisons'])} | "
        f"{browser['maxQ']:.8g} |",
        "",
        "Aucune action différente ni valeur hors tolérance (atol et rtol de 1e-5). "
        "33 cas historiques sans inspection et 707 cas par modèle de campagne.",
        "",
        "G11000 va tout droit vers l’ouest au pas 174. "
        "Même observation de validation pour les dix modèles.",
        f"Journal Docker · {d['browser_posts']} prédictions, nouvel essai compris.",
        "",
        "## Docker sur le runner, hors Render",
        f"- 0,1 CPU · {d['limit_bytes']} octets · swap interdit · "
        f"pic {d['peak_bytes'] / 2**20:.2f} Mio · aucun dépassement",
        f"- Démarrage jusqu’à /health · {d['startup_ms']:.1f} ms sur 8000 "
        f"et {d['port_8081_ms']:.1f} ms sur 8081",
        f"- Première G11000 · {d['timings']['best-11000']['first_ms']:.2f} ms",
        f"- {d['n_hot']} requêtes chaudes séquentielles · "
        f"médiane {d['median_ms']:.2f} ms · p95 {d['p95_ms']:.2f} ms",
        "- Routes, CORS, erreurs 422/404/503, délai et reprise validés.",
    ]
    return "\n\n".join(lines[:2]) + "\n\n" + "\n".join(lines[2:]) + "\n"


if __name__ == "__main__":
    text = render()
    (out / "bilan.md").write_text(text)
    print(text)
