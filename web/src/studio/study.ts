import { catalogue } from "../data.ts";
import { drawCharts, colors } from "../charts.ts";
import { levels } from "../engine.ts";
import { verified, type Agent } from "../live/model.ts";
import { $, fmt, icon, label, pick, signed, titles } from "../ui.ts";
import { catalog, option, raw, short } from "./catalog.ts";

interface Pair {
  gap: number;
  ci: number[];
  results: number[];
}
interface Row {
  lot: string;
  phase: string;
  level: string;
  agent: Agent;
  n: number;
  mean: number;
  median: number;
  record: number;
  fill: number;
  ends: Record<string, number>;
  pair: Pair | null;
}
interface Measures {
  results: { rows: Row[]; reference: Agent };
  learning: {
    initializations: number[];
    families: Record<
      string,
      {
        chosen: number;
        series: { x: number; scores: number[]; mean: number }[];
      }
    >;
  };
}
type View = "learning" | "compare";
const endings: Record<string, string> = {
  out_of_bounds: "Bord",
  obstacle: "Obstacle",
  self_collision: "Corps",
  inactivity: "Inactivité",
  transition_limit: "Interruptions",
  wins: "Victoires",
};
const control = (id: string) => $<HTMLSelectElement>("sl-" + id);
const filters = (id: string, name: string, values: Record<string, string>) =>
  pick(
    "sl-" + id,
    name,
    Object.entries(values)
      .map(([k, v]) => option(k, v))
      .join(""),
  );
function pair(p: Pair | null) {
  return p
    ? `<b>${signed(p.gap, 2)} pommes</b> · IC 95 % [${p.ci.map((x) => fmt(x, 2)).join(" à ")}]`
    : "Écart apparié indisponible";
}
const stat = (caption: string, value: string, detail: string) =>
  `<article><small>${caption}</small><strong>${value}</strong><span>${detail}</span></article>`;
function ranking(data: Measures["results"], lot: string) {
  const phase = control("phase").value,
    level = control("group").value;
  const rows = data.rows
    .filter((r) => r.phase === phase && r.level === level && r.lot === lot)
    .sort((a, b) => b.mean - a.mean);
  const best = rows[0],
    record = rows.reduce((a, b) => (b.record > a.record ? b : a)),
    t4 = rows.find((r) => r.agent === raw)!;
  $("sl-ranks").innerHTML = `<div class="sl-highlights">
 ${stat("Meilleure moyenne", fmt(best.mean, 2), short[best.agent])}
 ${stat("Record en pommes", fmt(record.record), short[record.agent])}
 ${stat("Parties par agent", fmt(best.n), level === "all" ? "Trois niveaux équilibrés" : control("group").selectedOptions[0].text)}
 </div>
 <div class="card sl-effect"><h2>${icon("Activity")}L’effet de Q07</h2><p>À poids identiques, Q07 ajoute à T4 la recherche et le suivi d’un plan. Écart face à T4 brut <br>${pair(t4.pair)}</p></div>
 <div class="sl-table">
 <div class="sl-row sl-head"><span>Agent</span><span>Moyenne</span><span>Médiane</span><span>Record</span><span>Rempli</span><span>Interruptions</span><span>Victoires</span></div>
 ${rows
   .map((r, i) => {
     const p = r.pair;
     return `<details data-agent="${r.agent}"><summary class="sl-row"><b><i>${i + 1}</i>${short[r.agent]}${icon("ChevronDown")}</b>
 ${[fmt(r.mean, 2), fmt(r.median, 1), fmt(r.record), fmt(100 * r.fill, 2) + " %", fmt(r.ends.transition_limit), fmt(r.ends.wins)].map((value, j) => `<span><small>${["Moyenne", "Médiane", "Record", "Rempli", "Interruptions", "Victoires"][j]}</small>${value}</span>`).join("")}</summary>
 <div class="sl-detail"><strong>${r.agent} · ${r.n} parties</strong>
 <p>${Object.entries(r.ends)
   .map(([key, n]) => endings[key] + " " + fmt(n))
   .join(" · ")}</p>
 ${r.agent === data.reference ? "Référence des écarts appariés" : `Q07 face à ${short[r.agent]} · ${pair(p)}${p ? `<p>Q07 devant ${p.results[0]} fois · ${p.results[1]} égalités · derrière ${p.results[2]} fois.</p>` : ""}`}</div></details>`;
   })
   .join("")}</div>
 ${lot === "validation" ? "<p>G11000 est absent de cette validation.</p>" : ""}
 <details><summary>Protocole et lecture des résultats</summary><p>Terrains officiels de 15 × 15. Les deux horizons décrivent les mêmes trajectoires. Un agent encore actif au plafond est interrompu. Le record est le plus grand score individuel, la moyenne tient compte de toutes les parties. Le remplissage mesure la proportion de cases libres d’obstacles occupées.</p><p>Les écarts viennent des scores appariés avant arrondi. Les intervalles publiés quantifient leur incertitude. T5 brut et D0 utilisent des initialisations différentes. Une course locale ne modifie aucune mesure.</p></details>`;
}
export class Study {
  private observer?: ResizeObserver;
  private version = 0;
  private cache = new Map<string, unknown>();
  private select: (mode: "race" | "solo", agent?: string) => void;
  constructor(openGame: Study["select"]) {
    this.select = openGame;
  }
  leave() {
    this.version++;
    this.observer?.disconnect();
  }
  private async read<K extends keyof Measures>(name: K): Promise<Measures[K]> {
    if (!this.cache.has(name)) {
      const bytes = await verified(
        "study/" + name + ".json",
        catalog.summaries[name],
      );
      this.cache.set(name, JSON.parse(new TextDecoder().decode(bytes)));
    }
    return this.cache.get(name) as Measures[K];
  }
  async open(view: View) {
    const compare = view === "compare";
    $("sl-study").innerHTML =
      `<div class="sl-line sl-title"><h1>${titles[view]}</h1>${filters("lot", compare ? "Lot" : "Famille", compare ? { test: "M08-D · Test indépendant", validation: "M08-C-quater · Validation", v1: "V1 · Validation et test" } : { T4: "T4 · Imitation et DQN", T5: "T5 · Imitation et DQN", v1: "V1 · Historique" })}</div><div id="sl-results"></div>`;
    control("lot").onchange = () => void this.update(view);
    await this.update(view);
  }
  private async update(view: View) {
    this.leave();
    const v = this.version,
      lot = control("lot").value,
      root = $("sl-results");
    $("metrics").hidden = true;
    root.textContent = "Lecture des mesures…";
    try {
      if (lot === "v1") {
        const { metrics } = await import("../metrics.ts"),
          data = await catalogue();
        if (v !== this.version) return;
        root.textContent = "";
        $("metrics").hidden = false;
        await metrics(view, data);
      } else if (view === "compare") {
        const data = await this.read("results");
        if (v !== this.version) return;
        root.innerHTML = `<div class="sl-filter">
 ${filters("phase", "Horizon", { natural: "Fin naturelle", historical: "Plafond · 1 500 pas" })}
 ${filters("group", "Niveau", { all: "Tous les niveaux", ...Object.fromEntries(levels.map((l) => [l, label[l]])) })}
 <button class="flat" id="sl-local">${icon("GitCompare")}Course locale</button>
 </div><div id="sl-ranks"></div>`;
        $("sl-local").onclick = () => this.select("race");
        control("phase").onchange = control("group").onchange = () =>
          ranking(data, lot);
        ranking(data, lot);
      } else {
        const data = await this.read("learning");
        if (v === this.version) this.learn(root, data, lot);
      }
    } catch {
      if (v === this.version)
        root.textContent =
          "Données absentes ou altérées. Essayez un autre lot.";
    }
  }
  private learn(root: HTMLElement, data: Measures["learning"], family: string) {
    const { series, chosen } = data.families[family],
      last = series.at(-1)!;
    const names = ["Moyenne", ...data.initializations.map((i) => "Init. " + i)];
    root.innerHTML = `<section class="card graph">
 <h2>${icon("Activity")}${family} · Score de validation</h2>
 <p>Pommes par partie · 150 départs par initialisation</p>
 <div class="legend">${names.map((n, i) => `<span><i style="background:${colors[i]}"></i>${n}</span>`).join("")}</div>
 <div role="img" aria-label="Score des trois initialisations et moyenne selon les transitions" data-plot="0"></div>
 <div class="sl-line"><b>Transitions</b><span>C · Choisi ${fmt(chosen)} &nbsp; F · Fin ${fmt(last.x)}</span></div>
 <div class="sl-filter">${pick("sl-point", "Point de validation", series.map((s) => option(s.x, fmt(s.x) + (s.x === chosen ? " · Choisi" : s === last ? " · Fin" : s.x === 0 ? " · Imitation" : ""))).join(""))}<div id="sl-open"></div></div>
 <p id="sl-point-info"></p></section>
 <p>Le point zéro correspond à l’imitation de ${family === "T4" ? "A6" : "plusieurs enseignants, dont A6 et A4"}. Le DQN poursuit l’apprentissage avec imitation. Les lignes relient uniquement les jalons mesurés. La moyenne des trois initialisations détermine le jalon commun. Q07 s’applique à T4 en jeu. Son effet se lit dans Comparer.</p>
 <details><summary>Tableau des mesures · ${series.length} jalons</summary>
 <div class="sl-series">${series.map((s) => `<section><h3>${fmt(s.x)} transitions</h3>${[s.mean, ...s.scores].map((x, i) => `<span>${names[i]} <b>${fmt(x, 4)}</b></span>`).join("")}</section>`).join("")}</div></details>`;
    this.observer = drawCharts(root, [
      {
        transitions: series.map((s) => s.x),
        series: [
          series.map((s) => s.mean),
          ...data.initializations.map((_, i) => series.map((s) => s.scores[i])),
        ],
        markers: [
          { key: "C", transitions: chosen },
          { key: "F", transitions: last.x },
        ],
      },
    ]);
    const point = control("point");
    point.value = String(chosen);
    const inspect = () => {
      const s = series.find((r) => r.x === Number(point.value))!;
      const agents = catalog.available.filter(
        (id) => id.startsWith(family + "-") && id.split("-")[2] === point.value,
      );
      $("sl-open").innerHTML =
        agents
          .map(
            (id) =>
              `<button class="flat" data-generation="${id}">${icon("Play")}${short[id]}</button>`,
          )
          .join("") || "Poids indisponibles en direct";
      for (const button of $("sl-open").querySelectorAll<HTMLButtonElement>(
        "button",
      ))
        button.onclick = () => this.select("solo", button.dataset.generation);
      $("sl-point-info").textContent =
        "Moyenne " +
        fmt(s.mean, 2) +
        " pommes · " +
        data.initializations
          .map((i, k) => i + " → " + fmt(s.scores[k], 2))
          .join(" · ");
    };
    point.onchange = inspect;
    inspect();
    root.querySelector<HTMLElement>("[data-plot]")!.onclick = (e) => {
      const target = e.target as Element;
      if (target.localName !== "circle") return;
      const index = Array.from(
        target.parentElement!.querySelectorAll("circle"),
      ).indexOf(target as SVGCircleElement);
      point.value = String(series[index % series.length].x);
      inspect();
    };
  }
}
