import { levels, type Level } from "./engine.ts";
import { json, type Catalogue, type Model } from "./data.ts";
import { $, fmt, icon, label, name, pick, short } from "./ui.ts";

import { drawCharts, colors, type Chart } from "./charts.ts";
type ByLevel<T> = Record<Level, T>;
type Reasons = Record<string, number>;
interface Milestone {
  milestone: number;
  mean: number;
  episodes: number;
  transitions: number;
  first_seed: number;
  per_level: number;
  averages: ByLevel<number>;
  scores: ByLevel<number[]>;
  cycles: number;
  reasons: Reasons;
}
interface Stat {
  mean: number;
  median: number;
  max: number;
  zero_rate: number;
  count?: number;
  mean_steps?: number;
  cycle_rate?: number;
  reasons?: Reasons;
}
interface Final {
  seeds?: number[];
  agents: Record<
    string,
    {
      balanced_mean: number;
      overall: Stat & { count: number };
      levels: ByLevel<Stat>;
    }
  >;
}
interface Training {
  measurements: {
    episodes: number;
    transitions: number;
    epsilon: number;
    loss: number;
    levels: Partial<ByLevel<{ mean_score: number }>>;
  }[];
  phases: {
    first: number;
    last: number;
    assigned: Partial<ByLevel<number>>;
    first_observed_step: { transitions: number };
  }[];
}
function table(head: string[], rows: (string | number)[][]) {
  return `<div class="table" tabindex="0"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function legend(names: string[]) {
  return `<div class="legend">${names.map((n, i) => `<span><i style="background:${colors[i]}"></i>${n}</span>`).join("")}</div>`;
}
function summary(v: Milestone | undefined, l: Level): Stat | undefined {
  if (!v?.scores[l]?.length || v.averages[l] === undefined) return;
  const scores = [...v.scores[l]].sort((a, b) => a - b),
    n = scores.length;
  return {
    mean: v.averages[l],
    median: (scores[Math.floor((n - 1) / 2)] + scores[Math.floor(n / 2)]) / 2,
    max: scores[n - 1],
    zero_rate: scores.filter((x) => x === 0).length / n,
  };
}
const rate = (v: number) => fmt(100 * v, 1) + " %";
const causes = (r: Reasons) =>
  ["self_collision", "obstacle", "out_of_bounds", "inactivity"].map(
    (k) => r[k] ?? 0,
  );
const causeHeaders = ["Corps", "Obstacle", "Bord", "Inactivité", "Boucles"];
function milestone(rows: Milestone[], m: Model) {
  return rows.find(
    (v) => v.milestone === m.milestone && v.transitions === m.transitions,
  );
}
const score = (v?: number) => (v === undefined ? "—" : fmt(v, 2));
function difference(c: Catalogue, test: Final) {
  const { best, last } = c.aliases;
  const a = test.agents[best]?.balanced_mean,
    b = test.agents[last]?.balanced_mean;
  if (a === undefined || b === undefined) return "";
  const gap = Math.abs(a - b);
  const [leader, other] = a > b ? [best, last] : [last, best];
  const detail = gap
    ? ` en faveur de ${short(c.models[leader])} face à ${short(c.models[other])}`
    : "";
  return `<p class="difference">Écart global observé · <strong>${score(gap)} ${gap >= 2 ? "pommes" : "pomme"}</strong>${detail}.</p>`;
}
function compare(c: Catalogue, validation: Milestone[], test: Final) {
  const root = $("metrics");
  const models = Object.values(c.models)
    .filter((m) => milestone(validation, m))
    .sort((a, b) => a.episodes! - b.episodes!);
  let selected = [c.aliases.best, c.aliases.last, ""],
    final = false;
  function render() {
    const ids = final ? Object.keys(test.agents) : selected.filter(Boolean);
    const rows = ids.map((id) =>
      final ? undefined : milestone(validation, c.models[id]),
    );
    const names = ids.map((id) =>
      id === "uniform" ? "Aléatoire uniforme" : short(c.models[id]),
    );
    const means = ids.map((id, i) =>
      final ? test.agents[id].balanced_mean : rows[i]?.mean,
    );
    const stats = levels.map((l) =>
      ids.map((id, i) =>
        final ? test.agents[id].levels[l] : summary(rows[i], l),
      ),
    );
    const max = Math.max(...stats.flat().map((s) => s?.mean ?? 0), 1);
    const best = short(c.models[c.aliases.best]);
    const count = final
      ? test.agents[ids[0]].overall.count
      : rows[0] && rows[0].per_level * levels.length;
    const protocol = final
      ? `Le test final M03 utilise ${test.agents[ids[0]].levels[levels[0]]?.count ?? "—"} parties par niveau${test.seeds ? `, sur les graines ${fmt(test.seeds[0])} à ${fmt(test.seeds[1])}` : ""}. L’agent uniforme tire ses actions au hasard. G0, réseau non entraîné, est absent de ce test.`
      : rows[0]
        ? `Chaque génération joue les mêmes ${rows[0].per_level} scénarios par niveau, à partir de la graine ${fmt(rows[0].first_seed)}. La validation publiée ne détaille ni les pas moyens ni les causes de fin par niveau.`
        : "Données de validation indisponibles.";
    const choices = selected
      .map((_, i) =>
        pick(
          "agent" + i,
          "Génération " + (i + 1),
          (i === 2 ? '<option value="">Ajouter un 3ᵉ modèle</option>' : "") +
            models
              .map(
                (m) =>
                  `<option value="${m.model_id}" ${selected.includes(m.model_id) && selected[i] !== m.model_id ? "disabled" : ""}>${short(m)} · ${fmt(m.episodes!)} ép.</option>`,
              )
              .join(""),
        ),
      )
      .join("");
    root.innerHTML = `<div class="segments protocol"><button aria-pressed="${!final}">Validation</button><button aria-pressed="${final}">Test final</button></div>
 <section class="card comparison">
 <h2>${icon("ChartColumn")}Moyenne équilibrée</h2>
 <p>${count ?? "—"} parties par ${final ? "agent" : "modèle"} · pommes par partie</p>
 <div class="balanced">${names.map((n, i) => `<div style="--agent:${colors[i]}"><span>${n}</span><b>${score(means[i])}</b></div>`).join("")}</div>
 ${final ? difference(c, test) : ""}
 <p>${best} a été choisi en validation.</p>
 ${final ? "" : `<div class="choices">${choices}</div>`}
 <details><summary>Protocole</summary>
 <p>Chaque niveau compte pour un tiers de la moyenne. Les scores indiquent le nombre de pommes collectées. Les écarts sont calculés avant arrondi.</p>
 <p>${protocol}</p>
 <p>Les collisions, l’inactivité et les boucles sont comptées en parties. Une boucle peut aussi mener à l’inactivité. Le tiret signale une mesure indisponible.</p>
 </details>
 </section>
 <section class="card"><h2>${icon("Layers")}Score moyen par niveau</h2>
 <div class="bars">${levels.map((l, j) => `<div><h3>${label[l]}</h3>${stats[j].map((s, i) => `<div><span>${names[i]}</span><b>${score(s?.mean)}</b>${s ? `<i style="width:${(s.mean / max) * 100}%;background:${colors[i]}"></i>` : ""}</div>`).join("")}</div>`).join("")}</div></section>
 <section class="card"><h2>${icon("Layers")}Résultats détaillés</h2>
 ${levels
   .map(
     (l, j) =>
       `<h3>${label[l]}</h3>${table(
         [
           "Agent",
           "Moyenne",
           "Médiane",
           "Max.",
           "Scores nuls",
           ...(final ? ["Pas moyens", ...causeHeaders] : []),
         ],
         stats[j].map((s, i) => [
           names[i],
           score(s?.mean),
           s ? fmt(s.median, 1) : "—",
           s?.max ?? "—",
           s ? rate(s.zero_rate) : "—",
           ...(final
             ? [
                 score(s?.mean_steps),
                 ...(s?.reasons ? causes(s.reasons) : ["—", "—", "—", "—"]),
                 s?.cycle_rate !== undefined && s.count
                   ? Math.round(s.cycle_rate * s.count)
                   : "—",
               ]
             : []),
         ]),
       )}`,
   )
   .join("")}
 ${
   final
     ? ""
     : `<h3>Fins de partie · tous niveaux réunis</h3>${table(
         ["Agent", ...causeHeaders],
         rows.map((v, i) => [
           names[i],
           ...(v ? causes(v.reasons) : ["—", "—", "—", "—"]),
           v?.cycles ?? "—",
         ]),
       )}`
 }
 </section>`;
    root.querySelectorAll("button").forEach(
      (b, i) =>
        (b.onclick = () => {
          final = i === 1;
          render();
          root.querySelectorAll("button")[i].focus();
        }),
    );
    root.querySelectorAll("select").forEach((s, i) => {
      s.value = selected[i];
      s.onchange = () => {
        selected[i] = s.value;
        render();
        $("agent" + i).focus();
      };
    });
  }
  render();
}
let observer: ResizeObserver | undefined;
function learning(c: Catalogue, v: Milestone[], training: Training) {
  const m = training.measurements,
    tx = m.map((r) => r.transitions);
  const models = Object.values(c.models);
  const markers = [
    { key: "A", title: "Meilleur", model: c.models[c.aliases.best] },
    { key: "B", title: "Dernier", model: c.models[c.aliases.last] },
  ].map(({ model, ...mark }) => ({
    ...mark,
    model,
    transitions: model.transitions,
    mean: milestone(v, model)?.mean,
  }));
  const charts: Chart[] = [];
  function chart(
    title: string,
    transitions: number[],
    series: Chart["series"],
    validation = false,
  ) {
    const index =
      charts.push({
        transitions,
        series,
        markers: validation ? markers : undefined,
      }) - 1;
    return `<section class="card graph"><h2>${icon("TrendingUp")}${title}</h2>
    ${series.length > 1 ? legend(levels.map((l) => label[l])) : ""}
    <div role="img" aria-label="${title} selon les transitions" data-plot="${index}"></div>
    <small>Transitions</small>
    ${
      validation
        ? `<h3>Moyennes équilibrées · trois niveaux</h3>
    <div class="milestones">${markers.map((r) => `<div><b>${r.key}</b><span>${r.title} · ${short(r.model)}<small>${fmt(r.transitions)} transitions</small></span><strong>${score(r.mean)}</strong></div>`).join("")}</div>`
        : ""
    }</section>`;
  }
  $("metrics").innerHTML = `<div class="summary">${[
    ["Épisodes terminés", fmt(m.at(-1)!.episodes)],
    ["Transitions", fmt(tx.at(-1)!)],
    ["Jalons observés", v.length],
    ["Modèles de campagne", models.filter((x) => x.milestone !== null).length],
  ]
    .map(([k, n]) => `<div class="card">${k}<b>${n}</b></div>`)
    .join("")}</div>
 ${chart(
   "Validation · pommes par partie",
   v.map((r) => r.transitions),
   levels.map((l) => v.map((r) => r.averages[l])),
   true,
 )}
 <details class="card"><summary>Jalons de validation · ${v[0].per_level * levels.length} parties chacun</summary>
 ${table(
   [
     "Seuil",
     "Épisodes réels",
     "Transitions",
     ...levels.map((l) => label[l]),
     "Moyenne équilibrée",
     "Modèle jouable",
   ],
   v.map((r) => {
     const model = models.find(
       (a) => a.transitions === r.transitions && a.milestone === r.milestone,
     );
     return [
       fmt(r.milestone),
       fmt(r.episodes),
       fmt(r.transitions),
       ...levels.map((l) => fmt(r.averages[l], 2)),
       score(r.mean),
       model
         ? import.meta.env?.MODE === "evolution"
           ? `<button class="flat" data-card="${model.model_id === c.aliases.best ? "G11000" : model.model_id}">${name(model, c)} · Fiche</button>`
           : name(model, c)
         : "Non exporté",
     ];
   }),
 )}</details>
 <section class="card"><h2>${icon("Layers")}Phases d’entraînement</h2>
 <p>Répartition des parties affectées par difficulté et première transition vectorisée observée pour chaque phase. Des parties peuvent se terminer après le changement de phase.</p>
 ${table(
   ["Affectations", "Transition", ...levels.map((l) => label[l])],
   training.phases.map((r) => [
     fmt(r.first) + " – " + fmt(r.last),
     fmt(r.first_observed_step.transitions),
     ...levels.map((l) => fmt(r.assigned[l] ?? 0)),
   ]),
 )}
 </section>
 ${chart(
   "Entraînement · moyenne cumulée de pommes par partie",
   tx,
   levels.map((l) => m.map((r) => r.levels[l]?.mean_score)),
 )}
 <p>${m.length} relevés cumulatifs aux seuils de 100 épisodes. Un pas vectorisé peut dépasser le seuil. La difficulté élevée apparaît plus tard dans l’entraînement, car les premières phases proposent uniquement les niveaux facile et moyen.</p>
 ${chart("Exploration · epsilon", tx, [m.map((r) => r.epsilon)])}
 ${chart("Perte du DQN", tx, [m.map((r) => r.loss)])}
 <details class="card"><summary>Consulter les ${m.length} relevés d’entraînement</summary>
 ${table(
   [
     "Épisodes",
     "Transitions",
     ...levels.map((l) => label[l]),
     "Epsilon",
     "Perte",
   ],
   m.map((r) => [
     fmt(r.episodes),
     fmt(r.transitions),
     ...levels.map((l) =>
       r.levels[l] ? fmt(r.levels[l]!.mean_score, 3) : "—",
     ),
     fmt(r.epsilon, 5),
     fmt(r.loss, 6),
   ]),
 )}</details>`;
  observer = drawCharts($("metrics"), charts);
}
let request = 0;
export async function metrics(view: "compare" | "learning", c?: Catalogue) {
  observer?.disconnect();
  const id = ++request,
    root = $("metrics");
  root.textContent = "Chargement des mesures…";
  if (!c) {
    root.textContent = "Catalogue indisponible.";
    return;
  }
  try {
    const validation = await json<Milestone[]>(c.data.validation);
    if (view === "compare") {
      const final = await json<Final>(c.data.final);
      if (id === request) compare(c, validation, final);
    } else {
      const training = await json<Training>(c.data.training);
      if (id === request) learning(c, validation, training);
    }
  } catch {
    if (id === request)
      root.textContent =
        "Mesures indisponibles. Vérifiez les fichiers publics M03.";
  }
}
