"""Static HTML with no external assets, scripts or active network requests."""

from html import escape
from typing import Any

from monitor_data import ARCHIVE, BAD, DOWN, LIVE, OK, REVIEW, SCIENCE

CSS = """
*{box-sizing:border-box}body{margin:0;background:#eef3f6;color:#142839;
font:16px/1.52 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:1112px;margin:auto;padding:24px}
header{background:#0e2134;color:white;border-radius:20px;padding:30px}
.brand{font-size:21px;font-weight:800;letter-spacing:-.5px}.brand span{color:#66eed0}
.top,.line{display:flex;align-items:center;justify-content:space-between;gap:12px;
flex-wrap:wrap}
small{font-size:13px;color:#536677}header small{color:#cfdeeb}
h1{font-size:clamp(1.7rem,5vw,2.65rem);line-height:1.13;
letter-spacing:-.04em;margin:22px 0 12px}
h2{font-size:1.3rem;line-height:1.2;margin:32px 0 14px}p{margin:8px 0}
header p{max-width:750px;color:#d7e2ed}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;
border-top:1px solid #385066;margin-top:20px;padding-top:16px}
.stats b{display:block;font:700 1.4rem/1.35 system-ui;color:#74f1d2}
strong.tag{font:700 13px/1.3 system-ui,sans-serif;border-radius:20px;
background:#e6eef4;color:#31485a;display:inline-block;padding:6px 12px}
strong.ok{background:#baf7e4;color:#064937}strong.bad{background:#ffe3df;color:#872721}
strong.down{background:#fff1ce;color:#714200}
section,.panel{background:white;border:1px solid #d5e1e9;border-radius:15px;
overflow:hidden}
.panel,article{padding:20px 24px}article+article{border-top:1px solid #dbe4eb}
article, .panel, tr{break-inside:avoid}article small{display:block;margin-top:5px}
dl{display:grid;grid-template-columns:1fr 1.4fr;gap:14px;margin:8px 0 0}
dt{font-size:.83rem;color:#526477}dd{margin:1px 0}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:9px 5px;border-bottom:1px solid #e6ebef}
th{font-weight:600;font-size:.88em}th:first-child,td:first-child{text-align:left}
th:last-child,td:last-child{color:#006b56}footer{padding:22px 0;color:#43586c}
@media(max-width:600px){main{padding:10px}.panel,article,header{padding:15px}
.stats{grid-template-columns:1fr 1fr;gap:12px 8px}.stats b{font-size:1.15rem}
dl{grid-template-columns:1fr;gap:6px}.line{align-items:flex-start}table{font-size:.85rem}
th,td{padding:9px 2px}h2{margin-top:24px}body{font-size:15px}}
@media print{main{padding:0}body{font-size:11pt}header{color:#142839;background:white;
border:1px solid #b3caca}header p,header small,.brand span,.stats b{color:#143c48}
h2{break-after:avoid}}
"""


def tag(state: str) -> str:
    color = {OK: "ok", BAD: "bad", DOWN: "down", REVIEW: "down"}.get(state, "unknown")
    return f'<strong class="tag {color}">{escape(state)}</strong>'


def number(n: float) -> str:
    return f"{n:.2f}".replace(".", ",")


def summary(facts: dict[str, Any]) -> str:
    parity = facts.get("parity", {})
    scores = facts.get("scores", {})
    times = facts.get("http_m06", {})
    values = [
        (parity.get("cases"), "Cas publics M07"),
        (parity.get("divergences"), "Divergences M07"),
        (
            f"+{number(scores['difference'])}" if scores else None,
            "Écart en pommes · M03",
        ),
        (f"{times['median_ms']:.0f} ms" if times else None, "Médiane à chaud · M06"),
    ]
    items = "".join(
        f"<div><b>{escape(str(value)) if value is not None else '—'}</b>"
        f"<small>{label}</small></div>"
        for value, label in values
    )
    return f'<div class="stats">{items}</div>'


def scores(data: dict[str, Any]) -> str:
    if "scores" not in data:
        return "<p>Résultats non vérifiés.</p>"
    d = data["scores"]
    rows = ""
    for key, label, generation in [
        ("best-11000", "G11000", "11000"),
        ("g12000", "G12000", "12000"),
        ("historical-24000", "Historique", ""),
        ("uniform", "Aléatoire", ""),
    ]:
        val = number(d["validation"][generation]) if generation else "—"
        rows += (
            f"<tr><td>{label}</td><td>{val}</td><td>{number(d['final'][key])}</td></tr>"
        )
    lo, hi = d["ci95"]
    return f"""
    <div class="panel"><b>Pommes par partie · moyenne des trois niveaux</b>
    <table><thead><tr><th>Agent</th><th>Validation</th><th>Test figé</th></tr></thead>
    <tbody>{rows}</tbody></table>
    <p>G11000 a été choisi en validation sur 90 parties par jalon, 30 par niveau.
    Le test séparé porte sur 300 parties par agent, 100 par niveau.
    Un tiret indique qu’aucune comparaison de sélection n’est présentée.</p>
    <p><b>G11000 devance G12000 de {number(d["difference"])} pomme.</b>
    Intervalle bootstrap apparié à 95 % de +{number(lo)} à +{number(hi)}.</p>
    <p>Une seule campagne de
    {format(int(d["episodes"]), ",").replace(",", " ")} épisodes.
    G11000 termine {int(d["collisions"])} parties sur 300 par collision corporelle et
    n’obtient aucune victoire.
    Ces résultats ne permettent pas d’isoler l’effet de la
    progression de difficulté.</p></div>
    """


def render(report: dict[str, Any]) -> str:
    public = report["mode"] == "public"
    parts = [
        '<!doctype html><html lang="fr"><meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width,initial-scale=1">',
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '
        "style-src 'unsafe-inline'\">",
        "<title>SerpentLab AI · Supervision</title><style>",
        CSS,
        "</style><main>",
        '<header><div class="top"><div class="brand">SerpentLab <span>AI</span></div>',
        tag(report["verdict"]),
        "</div><h1>",
        "Contrôle de la publication" if public else "Lecture des preuves conservées",
        "</h1><p>",
        escape(report["advice"]),
        (
            "</p><p>Version déployée · " + escape(report["deployment"])
            if public and "deployment" in report
            else ""
        ),
        "</p><small>V1 · M07 · ",
        escape(report["generated_utc"].removesuffix("+00:00").replace("T", " ")),
        " UTC</small>",
        summary(report["facts"]),
        "</header>",
    ]
    for scope, headline in [
        (LIVE, "Parcours public"),
        (SCIENCE, "Évaluation scientifique"),
        (ARCHIVE, "Expériences et preuves conservées"),
    ]:
        parts.append(f"<h2>{headline}</h2>")
        if scope == SCIENCE:
            parts.append(scores(report["facts"]))
        parts.append("<section>")
        for row in report["checks"]:
            if row["scope"] != scope:
                continue
            parts.extend(
                [
                    '<article><div class="line"><b>',
                    escape(row["name"]),
                    "</b>",
                    tag(row["verdict"]),
                    "</div><dl><div><dt>Attendu</dt><dd>",
                    escape(row["expected"]),
                    "</dd></div><div><dt>Résultat</dt><dd>",
                    escape(row["result"]),
                    "</dd></div></dl><small>",
                    escape(scope),
                    " · ",
                    escape(row["source"]),
                    "</small></article>",
                ]
            )
        parts.append("</section>")
    parts.append("""<footer>Les compteurs HTTP de /metrics ne mesurent ni la latence ni
    le nombre de joueurs. Ils repartent à zéro avec le processus.
    Le suivi MLflow reste local. L’identifiant Render provient du reçu
    de publication.
    Aucun appareil physique testé. Aucun contrôle automatique en arrière-plan.</footer>
    </main></html>""")
    return "".join(parts)
