import { draw } from "../board.ts";
import { delta, facing } from "../engine.ts";
import {
  $,
  actions,
  arrow,
  describeAction,
  fmt,
  icon,
  pick,
  reasons,
  signed,
  type Icon,
} from "../ui.ts";
import {
  catalog,
  fields,
  identity,
  notice,
  option,
  playerSelect,
  sceneNames,
  short,
  title,
} from "./catalog.ts";
import { modified, type Display, type Timeline } from "./timeline.ts";

const tool = (id: string, text: string, mark: Icon) =>
  `<button class="square" id="sl-${id}" aria-label="${text}" title="${text}">${icon(mark)}</button>`;
const link = (id: string, text: string, mark: Icon) =>
  `<button class="flat" id="sl-${id}">${icon(mark)}${text}</button>`;
const lane = (i: number) => `<section class="sl-lane" data-lane="${i}">
<div class="sl-stats">
<span class="sl-apples">${icon("Target")}Pommes <b id="sl-score${i}">—</b></span><span>${icon("Layers")}Rempli <b id="sl-fill${i}">—</b></span><span>${icon("Timer")}Sans collecte <b id="sl-since${i}">—</b></span>
</div><div class="sl-board"><canvas id="sl-board${i}" tabindex="0" width="480" height="480"></canvas><strong id="sl-end${i}" hidden></strong></div>
</section>`;
const panel = (i: number) =>
  `<section id="sl-read${i}" class="card sl-read" data-lane="${i}"><div id="sl-desc${i}"></div><details><summary>${icon("Info")} Détails du calcul</summary><div id="sl-extra${i}"></div></details></section>`;
export const layout = `
<div id="sl-toolbar" hidden>
<div class="sl-modes" role="group" aria-label="Mode d’observation">
<button data-mode="solo">${icon("Activity")}Direct</button>
<button data-mode="race">${icon("GitCompare")}Course</button>
<button data-mode="replay">${icon("Clapperboard")}Relecture<span> enregistrée</span></button>
</div>
${link("demo", "Voir la première intervention", "Lightbulb")}
</div>
<section id="sl" hidden aria-label="Observer l’IA">
<div class="sl-heading">
<div><h1 id="sl-heading"></h1><span id="sl-status" class="status" role="status"></span></div>
<div class="sl-map"><span id="sl-caption"></span><span id="sl-active"></span></div>
</div>
<div id="sl-alert" role="alert"></div>
<div id="sl-pair">
<div class="sl-scores" role="group" aria-label="Plateau actif">
${[0, 1].map((i) => `<button id="sl-side${i}" aria-pressed="false"><span>${i ? "B" : "A"}</span><span><b></b><small></small></span><strong></strong></button>`).join("")}
</div>
<div id="sl-gap"></div>
</div>
${lane(0)}${lane(1)}
<div id="sl-tools"><div id="sl-player">
<div class="sl-time"><span id="sl-step"></span><input id="sl-seek" type="range" min="0" max="1" value="0" aria-label="Pas joués"><span id="sl-known"></span></div>
<div class="sl-controls">
${tool("reset", "Recommencer", "RotateCcw")}${tool("prev", "Pas précédent", "StepBack")}<button id="sl-play" class="primary"></button>${tool("next", "Pas suivant", "StepForward")}${pick("sl-speed", "Vitesse demandée", [2, 5, 10, 20, 50].map((v) => option(v, v + " pas/s")).join(""))}
</div><div class="sl-line sl-sub"><span id="sl-clock"></span><span id="sl-rate"></span></div>
</div>
<div id="sl-jumps">
${link("first", "Premier écart", "GitCompare")}${link("apple", "Collecte", "Target")}${link("edit", "Intervention", "Activity")}${link("last", "Avant la fin", "StepBack")}
<label><input id="sl-path" type="checkbox" checked> Trajet prévu</label>
</div>
<section class="card" id="sl-settings">
<div class="sl-line"><h2>${icon("SlidersHorizontal")}Configuration</h2><span id="sl-verified"></span></div>
<div id="sl-picks"></div>
<div class="sl-line sl-note"><span id="sl-note"></span>${link("legacy", "Labo V1", "Network")}</div>
</section>
</div>
${panel(0)}${panel(1)}
<details id="sl-guide"><summary>${icon("Info")} Comprendre la lecture</summary>
<p>Le curseur parcourt les pas déjà calculés en direct et toute la scène en relecture. Les raccourcis passent au prochain événement connu, puis reviennent au premier. « Avant la fin » remonte cinq pas avant la fin du plateau sélectionné. Le plafond suspend au pas 1 500. Continuer conserve le tirage et la mémoire.</p>
<p>Les pointillés montrent le trajet encore prévu, action courante comprise. Une intervention modifie le choix du réseau sur son propre plateau. Après un désaccord, les serpents évoluent séparément. Les pommes peuvent alors apparaître à des endroits différents. Le duel du labo V1 compare deux décisions sur une même position.</p>
<p>Hors commandes, Espace alterne lecture et pause. Les flèches gauche et droite déplacent le curseur d’un pas. Les gestes de direction sont réservés à Jouer.</p></details>
</section>
<section id="sl-study" hidden></section>`;

export function configure(t: Timeline) {
  const replay = t.mode === "replay",
    race = t.mode === "race";
  const names = Object.entries(sceneNames)
    .map(([id, name]) => option(id, name))
    .join("");
  const horizon = `<label>Durée${pick("sl-limit", "Durée", option("natural", "Fin naturelle") + option("limited", "1 500 pas"))}</label>`;
  $("sl-picks").innerHTML = replay
    ? `<label>Exemple de développement${pick("sl-scene", "Scène", names)}</label>${horizon}${link("run", "Relancer en direct", "Play")}`
    : `<label>${race ? "Agent A" : "Agent"}${playerSelect(false, !race)}</label>${race ? `<label>Agent B${playerSelect(true, false)}</label>` : ""}${fields()}${horizon}`;
  syncSelect(t);
  $("sl-legacy").hidden = race || replay;
  $("sl-demo").hidden = replay;
  $("sl-first").hidden = !race && !replay;
}
export function syncSelect(t: Timeline) {
  const { setup, scene } = t;
  for (const [key, value] of Object.entries({
    a: setup.players[0],
    b: setup.players[1],
    seed: setup.seed,
    level: setup.level,
    scene,
    limit: t.limited ? "limited" : "natural",
    speed: t.speed,
  })) {
    const el = $<HTMLSelectElement>("sl-" + key);
    if (el) el.value = String(value);
  }
  $<HTMLInputElement>("sl-path").checked = t.path;
  $("sl-note").textContent =
    t.mode === "replay"
      ? "Exemple de développement · décisions enregistrées"
      : notice(setup.players);
  $("sl-verified").textContent =
    t.mode === "replay"
      ? ""
      : setup.players.every((p) => catalog.verified.includes(p))
        ? "Direct vérifié"
        : "Calcul local";
}

const causes: Record<string, string> = {
  raw: "Choix du réseau",
  forced: "Aucun coup légal",
  win: "Dernière pomme",
  route: "Nouveau plan",
  follow: "Suivi du plan",
  fallback: "Solution de repli",
  avoid_trap: "Impasse évitée",
  no_better_option: "Aucune meilleure option",
  protected: "Trajet protégé",
  defer: "Trajet écarté",
  invalidated: "Plan abandonné",
  collision: "Collision évitée",
  space: "Espace accessible",
  inactivity: "Délai d’inactivité",
  no_network: "Analyse géométrique",
  repeat: "Position répétée",
  lookahead: "Recherche en profondeur",
};
const triggers: Record<string, string> = {
  deadline: "inactivité",
  collision: "collision",
  repeat: "boucle",
  growth: "collecte",
  partition: "espace réduit",
  density: "densité",
  risk: "risque",
};
export function paint(t: Timeline) {
  t.frames.forEach(({ state: s, decision: d }, i) => {
    const canvas = $<HTMLCanvasElement>("sl-board" + i);
    if (!canvas.clientWidth) return;
    canvas.setAttribute(
      "aria-label",
      `${short[t.setup.players[i]]}, plateau ${s.width} par ${s.height}, ${s.steps} pas joués, score ${s.score}`,
    );
    draw(canvas, s, d?.turn);
    if (!t.path || !d?.plan) return;
    route(canvas, s, d.plan);
  });
}
export function route(
  canvas: HTMLCanvasElement,
  s: Display["state"],
  plan: string,
) {
  const ctx = canvas.getContext("2d")!;
  let [x, y] = s.body[0],
    dir = s.direction;
  ctx.save();
  ctx.beginPath();
  for (let k = 0; k < plan.length; k++) {
    dir = facing(dir, Number(plan[k]));
    x += delta[dir][0];
    y += delta[dir][1];
    if (!k)
      ctx.moveTo(x + 0.5 - delta[dir][0] * 0.2, y + 0.5 - delta[dir][1] * 0.2);
    ctx.lineTo(x + 0.5, y + 0.5);
  }
  ctx.strokeStyle = "#211d42";
  ctx.lineWidth = 0.19;
  ctx.stroke();
  ctx.strokeStyle = "#cbbcff";
  ctx.lineWidth = 0.11;
  ctx.setLineDash([0.2, 0.13]);
  ctx.stroke();
  ctx.restore();
}
export const ending = (f: Display) =>
  f.state.end_reason
    ? reasons[f.state.end_reason]
    : f.capped
      ? "Plafond de 1 500 pas"
      : "";
function explain(t: Timeline, f: Display, i: number) {
  const { decision: d, state: s } = f,
    id = t.setup.players[i],
    name = short[id],
    el = $("sl-desc" + i);
  const over = ending(f);
  const info = [
    id,
    identity(id),
    catalog.agents[id]?.model,
    fmt(s.steps) + " pas joués",
    fmt(s.moves) + " déplacements",
    f.interventions !== null && catalog.agents[id]?.policy !== "A0"
      ? "Interventions jouées · " + fmt(f.interventions)
      : "",
  ];
  if (!d) {
    el.innerHTML = `<h2>${icon("Target")}${name} · ${over}</h2><p>${fmt(s.score)} pommes en ${fmt(s.steps)} pas. ${f.capped ? "Continuer conserve cette partie." : "Revenez aux derniers pas avec le curseur."}</p>`;
  } else {
    const changed = modified(f),
      reason = d.reason || d.cause;
    const searched = !!d.trigger || (d.states ?? 0) > 1 || !!d.plan;
    const hint =
      d.raw === null
        ? "Sans réseau"
        : reason === "follow"
          ? changed
            ? "Suivi du plan · action modifiée"
            : "Suivi du plan"
          : changed
            ? "Action modifiée"
            : searched
              ? "Choix confirmé après recherche"
              : "Sans recherche";
    const detail = [
      d.invalid && reason !== "invalidated" ? "Plan abandonné" : "",
      reason === "follow" || reason === "raw" ? "" : causes[reason],
      d.trigger ? triggers[d.trigger] : "",
      d.plan
        ? `${d.plan.length} coup${d.plan.length > 1 ? "s" : ""} au plan`
        : "",
    ].filter(Boolean);
    const tie = d.q?.some((a, j, arr) =>
      arr.slice(j + 1).some((b) => signed(a) === signed(b)),
    );
    const raw = d.raw;
    el.innerHTML = `<div class="sl-line"><h2>${icon("Activity")}Décision · pas ${fmt(s.steps + 1)}</h2><small>${name}</small></div>
 ${raw !== null && d.q ? `<div class="sl-line sl-proposal">Le réseau propose <b>${actions[raw]}</b></div><div class="sl-values">${d.q.map((v, k) => `<div class="${k === raw ? "sl-max" : ""}" title="${v}">${actions[k]}<b>${signed(v)}</b></div>`).join("")}</div>${tie ? `<small>Q arrondis à égalité · choix réel : ${actions[raw]}. Valeurs exactes en détail.</small>` : ""}` : "<p>Le planificateur évalue les coups légaux, les sorties accessibles et les visites précédentes.</p>"}
 <div class="sl-execute ${changed ? "sl-changed" : ""}">${icon(arrow[facing(s.direction, d.turn)])}<div><small>L’agent exécute</small><b>${describeAction(s.direction, d.turn)}</b></div></div>
 <div class="sl-why"><strong>${hint}</strong>${detail.length ? " · " + detail.join(" · ") : ""}</div>`;
    if (d.q)
      info.push(
        "Les Q estiment le retour futur de chaque action. Le plus grand Q en précision float32 gagne. À égalité exacte, la première action dans l’ordre droit, gauche, droite est retenue.",
        ...d.q.map((v, k) => actions[k] + " · " + v),
      );
    if (d.raw === null) {
      const [x, y] = s.body[0],
        [dx, dy] = delta[facing(s.direction, d.turn)];
      info.push(
        "Trajet du coup · colonne " +
          (x + 1) +
          ", ligne " +
          (y + 1) +
          " → colonne " +
          (x + dx + 1) +
          ", ligne " +
          (y + dy + 1) +
          ". A6 réévalue au pas suivant.",
      );
    }
    if (d.compute !== undefined)
      info.push(fmt(d.compute, 2) + " ms de décision");
    if (d.states)
      info.push(fmt(d.states + (d.extra ?? 0)) + " état(s) examiné(s)");
    if (d.depth) info.push("Profondeur · " + d.depth);
    if (d.plan)
      info.push(
        "Plan restant · " +
          d.plan
            .split("")
            .map((a) => actions[Number(a)])
            .join(" → "),
      );
  }
  $("sl-extra" + i).innerHTML = info
    .filter(Boolean)
    .map((line) => `<div>${line}</div>`)
    .join("");
}
export function show(t: Timeline) {
  $("sl").dataset.side = String(t.side);
  $("sl-active").textContent =
    t.frames.length === 2 ? "· Plateau " + (t.side ? "B" : "A") : "";
  t.frames.forEach((f, i) => {
    const { state: s } = f,
      agent = t.setup.players[i],
      status = ending(f);
    $("sl-score" + i).textContent = fmt(s.score);
    $("sl-fill" + i).textContent =
      fmt(
        (100 * s.body.length) / (s.width * s.height - s.obstacles.length),
        1,
      ) + " %";
    $("sl-since" + i).innerHTML = `${s.since}<small> / 150</small>`;
    $("sl-end" + i).hidden = !status;
    $("sl-end" + i).textContent = status;
    const side = $("sl-side" + i);
    Object.assign(side.dataset, {
      agent,
      steps: s.steps,
      score: s.score,
      end: s.end_reason ?? (f.capped ? "limit" : ""),
      since: s.since,
      raw: f.decision?.raw ?? "",
      turn: f.decision?.turn ?? "",
      interventions: f.interventions ?? "",
      plan: f.decision?.plan ?? "",
      compute: f.decision?.compute ?? "",
    });
    side.setAttribute("aria-pressed", String(t.side === i));
    side.querySelector("b")!.textContent = short[agent];
    side.querySelector("small")!.textContent = status
      ? status + " · " + fmt(s.steps)
      : f.decision
        ? (modified(f) ? "Modifié · " : "") + actions[f.decision.turn]
        : "";
    side.querySelector("strong")!.textContent = String(s.score);
    explain(t, f, i);
  });
  $("sl").dataset.first = String(t.first);
  if (t.frames.length === 2) {
    const gap = t.frames[0].state.score - t.frames[1].state.score;
    const lead = gap
      ? short[t.setup.players[gap > 0 ? 0 : 1]] + " +" + Math.abs(gap)
      : "Égalité";
    $("sl-gap").textContent =
      lead +
      " · " +
      (t.first ? "1er écart au pas " + fmt(t.first) + " · " : "") +
      (t.common ? "Même position" : "Trajectoires séparées");
  }
  paint(t);
}
export function heading(t: Timeline) {
  $("sl-heading").textContent =
    t.mode === "solo"
      ? title[t.setup.players[0]]
      : t.mode === "race"
        ? "Course en direct"
        : sceneNames[t.scene];
}
