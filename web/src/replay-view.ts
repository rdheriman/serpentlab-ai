import { draw } from "./board.ts";
import { delta, facing, type State } from "./engine.ts";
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
} from "./ui.ts";
import {
  atLimit,
  stateAt,
  witness,
  type Decision,
  type Pair,
  type Track,
} from "./replay-data.ts";

const control = (id: string, title: string, mark: Icon, text = "") =>
  `<button id="rp-${id}" aria-label="${title}" title="${title}" class="${text ? "flat" : "square"}">${icon(mark)}${text}</button>`;
const board = (side: string) => `<section class="rp-board" id="rp-${side}">
 <div class="rp-head"><h2></h2><strong></strong></div>
 <canvas id="rp-${side}-canvas" width="450" height="450"></canvas>
 <div class="rp-stats"></div></section>`;

export const layout = `<section id="rp" aria-label="Relecture enregistrée" hidden>
 <div class="rp-heading"><h1>${icon("Clapperboard")}Relecture enregistrée</h1>
 <span id="rp-status" class="status"></span>
 <button id="rp-live" class="flat" title="Revenir à Observer l’IA en direct">${icon("Bot")} V1 en direct</button></div>
 <div class="rp-picks">
 ${pick("rp-scene", "Scène de développement", '<option value="detour">Détour · Moyen</option><option value="poursuite">Poursuite · Difficile</option><option value="ouverture">Ouverture · Facile</option><option value="witness">G11000 · Moyen</option>', "Layers")}
 ${pick("rp-horizon", "Horizon de relecture", '<option value="natural">Fin naturelle</option><option value="limited">1 500 pas</option>')}
 </div>
 <div id="rp-message" role="status"></div>
 <div id="rp-loaded" hidden>
 <div id="rp-pair">
 <div id="rp-tabs" role="group" aria-label="Plateau affiché"><button id="rp-show-left"></button><button id="rp-show-right"></button></div>
 ${board("left")}${board("right")}
 </div>
 <section id="rp-analysis" aria-label="Décisions des agents"></section>
 <section id="rp-player" aria-label="Lecture synchronisée">
 <div class="rp-line"><span id="rp-progress"></span>
 <input type="range" id="rp-position" min="0" aria-label="Nombre de pas joués">
 <span id="rp-next-step"></span></div>
 <div class="rp-buttons"><div class="rp-controls">
 ${control("start", "Début", "RotateCcw")}${control("prev", "Pas précédent", "StepBack")}
 <button id="rp-play" class="primary"></button>
 ${control("next", "Pas suivant", "StepForward")}
 ${pick("rp-speed", "Vitesse de lecture", [2, 5, 10, 20, 50].map((v) => `<option value="${v}" ${v === 5 ? "selected" : ""}>${v} pas/s</option>`).join(""))}
 </div><div class="rp-jumps">
 ${control("first", "Premier désaccord", "GitCompare", "1er écart")}
 ${control("edit", "Prochaine intervention de Q07", "Activity", "Intervention")}
 ${control("apple", "Prochaine collecte dans l’une des parties", "Target", "Collecte")}
 </div></div></section>
 <div id="rp-note"></div>
 </div></section>
 <button id="rp-open" class="flat" hidden>${icon("Clapperboard")} Relecture enregistrée</button>`;

function planLine(canvas: HTMLCanvasElement, s: State, plan: string) {
  if (!plan) return;
  const ctx = canvas.getContext("2d")!;
  ctx.save();
  let [x, y] = s.body[0],
    dir = s.direction;
  ctx.beginPath();
  for (const [i, action] of Array.from(plan).entries()) {
    dir = facing(dir, Number(action));
    x += delta[dir][0];
    y += delta[dir][1];
    if (i === 0) ctx.moveTo(x + 0.5, y + 0.5);
    else ctx.lineTo(x + 0.5, y + 0.5);
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#241b47";
  ctx.lineWidth = 0.21;
  ctx.stroke();
  ctx.strokeStyle = "#cabaff";
  ctx.lineWidth = 0.12;
  ctx.setLineDash([0.23, 0.18]);
  ctx.stroke();
  ctx.restore();
}
function arena(
  side: string,
  name: string,
  track: Track,
  n: number,
  limited: boolean,
) {
  const s = stateAt(track, n),
    canvas = $<HTMLCanvasElement>("rp-" + side + "-canvas"),
    box = $("rp-" + side);
  const stopped = atLimit(s, limited),
    decision = stopped ? undefined : track.decisions[s.steps];
  const status = s.end_reason
    ? reasons[s.end_reason]
    : stopped
      ? "Plafond atteint"
      : describeAction(s.direction, decision!.action);
  const direction = decision
    ? icon(arrow[facing(s.direction, decision.action)])
    : icon("Pause");
  const fill = fmt(
    (100 * s.body.length) / (s.width * s.height - s.obstacles.length),
    1,
  );
  box.querySelector("h2")!.textContent = name;
  box.querySelector("strong")!.innerHTML =
    `<small>Score</small> ${fmt(s.score)}`;
  box.querySelector(".rp-stats")!.innerHTML =
    `<span>Rempli à <b>${fill} %</b></span><span>Sans collecte <b>${s.since} / 150</b></span>`;
  const tab = $("rp-show-" + side);
  tab.innerHTML = `${name} <b>${s.score}</b>${direction}`;
  const text = `${name} · score ${s.score} · ${s.steps} pas · ${status}`;
  tab.setAttribute("aria-label", text);
  canvas.setAttribute("aria-label", text);
  box.dataset.steps = String(s.steps);
  box.dataset.end = s.end_reason ?? (stopped ? "limit" : "");
  draw(canvas, s, decision?.action);
  if (decision) planLine(canvas, s, decision.plan);
  const summary = `<div class="rp-choice"><b>${name}</b><span>${direction} ${status}${decision ? "" : " · " + fmt(s.steps) + " pas"}</span></div>`;
  return { s, decision, summary };
}

const trigger: Record<string, string> = {
  deadline: "délai d’inactivité",
  growth: "collecte proche",
  partition: "espace réduit",
  collision: "risque de collision",
  repeat: "boucle",
};
const explanation: Record<string, string> = {
  route: "Nouveau plan",
  follow: "Suivi du plan",
  forced: "Aucune issue légale",
  fallback: "Solution de repli",
  avoid_trap: "Impasse évitée",
  no_better_option: "Aucune meilleure option",
  raw: "Pas de recherche",
  win: "Victoire",
  invalidated: "Retour au réseau",
};
function why(d: Decision) {
  const action = d.action === d.raw ? "Action inchangée" : "Action modifiée";
  const search = d.trigger ? "Recherche · " + trigger[d.trigger] : "";
  const reason =
    explanation[d.reason] +
    (d.plan
      ? " · " + d.plan.length + " coup" + (d.plan.length === 1 ? "" : "s")
      : "");
  return `<div id="rp-reason">${[d.invalidated ? "Plan abandonné" : "", search, reason, action].filter(Boolean).join(" · ")}</div>`;
}
function values(name: string, d: Decision) {
  return `<div class="rp-q"><b>${name}</b>${d.q.map((v, i) => `<span title="${v}" class="${i === d.raw ? "rp-best" : ""}">${signed(v, 3)}</span>`).join("")}</div>`;
}
export function paint(pair: Pair, n: number, limited: boolean) {
  const v1 = pair.left.agent === witness,
    name = v1 ? "G11000" : "T4 brut",
    same = n < pair.first,
    shared = same && !v1;
  const a = arena("left", name, pair.left, n, limited),
    b = arena("right", "T4 + Q07", pair.right, n, limited);
  const first = n === pair.first - 1,
    cap = limited && n === 1500 && pair.total > n,
    done = n === pair.total;
  const d = b.decision;
  const title = done
    ? "Fins naturelles"
    : cap
      ? "Plafond atteint"
      : first
        ? v1
          ? "Premier désaccord"
          : "Première intervention"
        : d && d.raw !== d.action
          ? "Intervention de Q07"
          : d?.reason === "follow"
            ? "Suivi du plan"
            : "Décisions";
  const note = done
    ? "Les scores résument deux parties entières."
    : cap
      ? "La trajectoire continue en lecture naturelle."
      : shared
        ? "Même plateau, mêmes poids et mêmes Q."
        : same
          ? "Même plateau, deux réseaux distincts."
          : "Après l’écart, chaque réseau voit son plateau.";
  const q = `<div class="rp-values"><div class="rp-q"><b>Valeurs Q</b>${actions.map((v) => `<span>${v}</span>`).join("")}</div>
 ${a.decision ? values(shared ? "T4" : name, a.decision) : ""}${!shared && d ? values("T4 + Q07", d) : ""}</div>`;
  const proposal = (agent: string, choice: Decision) =>
    `<div class="rp-choice"><b>${agent}</b><span>${actions[choice.raw]}</span></div>`;
  const analysis = $("rp-analysis");
  analysis.innerHTML = `<div class="rp-kicker">${icon("Activity")} ${done || cap ? fmt(n) + " pas joués" : "Prochain coup · pas " + fmt(n + 1)}</div>
 <h2>${title}</h2><p>${note}</p>
 ${done || cap ? "" : `<h3>Réseau propose</h3>${a.decision ? proposal(shared ? "T4 commun" : name, a.decision) : ""}${!shared && d ? proposal("T4 + Q07", d) : ""}${q}`}
 ${
   done || cap
     ? `<h3>Pommes collectées</h3><div class="rp-totals">
 ${[a, b].map(({ s }, i) => `<div><b>${i ? "T4 + Q07" : name}</b><strong>${s.score}</strong><small>${fmt(s.moves)} déplacements</small></div>`).join("")}</div>`
     : ""
 }
 <h3>${done || cap ? "Résultats" : "Agent exécute"}</h3>${a.summary}${b.summary}
 ${done || cap ? `<div id="rp-reason">Premier écart au pas ${pair.first} · ${pair.right.edits.filter((i) => i < n).length} interventions de Q07 en ${fmt(b.s.steps)} pas</div>` : d ? why(d) : ""}
 ${d && d.plan.length > 1 ? '<small class="rp-path">Pointillés · plan restant de Q07, coup inclus</small>' : ""}`;
  return { done, cap };
}
