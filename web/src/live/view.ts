import { draw } from "../board.ts";
import { delta, facing, levels } from "../engine.ts";
import {
  $,
  actions,
  arrow,
  describeAction,
  fmt,
  icon,
  label,
  pick,
  reasons,
  signed,
  type Icon,
} from "../ui.ts";
import type { Frame } from "./channel.ts";
import { agents, type Agent } from "./model.ts";
import type { Settings } from "./session.ts";

export const names: Record<Agent, string> = {
  G11000: "G11000 · V1",
  "T4-42-250016-A0": "T4 brut",
  "T4-42-250016-Q07": "T4 + Q07",
  "T5-42-125024-A0": "T5 brut · 42",
  "T5-43-125024-D0": "T5 + D0 · 43",
  A6: "A6 · sans réseau",
};
const tool = (id: string, title: string, mark: Icon) =>
  `<button id="lv-${id}" class="square" title="${title}" aria-label="${title}">${icon(mark)}</button>`;
export const layout = `<button id="lv-return" class="flat" hidden>${icon("Activity")} Partie en direct</button>
<section id="lv" hidden>
 <div class="lv-header"><div class="inline"><h1>Partie en direct</h1><span class="status" id="lv-status"></span></div>
 <div class="inline"><button id="lv-replay" class="flat">${icon("Clapperboard")} Relecture enregistrée</button>
 <button id="lv-v1" class="flat">${icon("Bot")} Observer V1</button></div></div>
 <div class="lv-match">
 <div class="stats"><div>${icon("Target")}<span>Score</span><b id="lv-score"></b></div><div>${icon("Footprints")}<span>Pas joués</span><b id="lv-step"></b></div><div>${icon("Timer")}<span>Sans collecte</span><b id="lv-since"></b></div></div>
 <div class="lv-field"><canvas id="lv-board" width="500" height="500" tabindex="0"></canvas><div id="lv-end" hidden></div></div>
 <div class="lv-controls">${tool("reset", "Recommencer", "RotateCcw")}${tool("back", "Pas précédent", "StepBack")}<button id="lv-play" class="primary"></button>${tool("next", "Pas suivant", "StepForward")}
 ${pick("lv-speed", "Cadence demandée", [2, 5, 10, 20, 50].map((n) => `<option value="${n}" ${n === 10 ? "selected" : ""}>${n} pas/s</option>`).join(""))}</div>
 <div class="lv-rate"><span id="lv-label"></span><span id="lv-rate"></span></div>
 </div>
 <section class="card" id="lv-settings">
  <h2>${icon("SlidersHorizontal")} Configuration <small id="lv-badge"></small></h2>
  <div class="lv-fields">
   <div><label for="lv-agent">Agent</label>${pick("lv-agent", "Agent", agents.map((a) => `<option value="${a}" ${a.endsWith("Q07") ? "selected" : ""}>${names[a]}</option>`).join(""), "BrainCircuit")}</div>
   <div><label for="lv-level">Difficulté</label>${pick("lv-level", "Difficulté", levels.map((a) => `<option value="${a}" ${a === "8x1" ? "selected" : ""}>${label[a]}</option>`).join(""))}</div>
   <div><label for="lv-seed">Graine de développement</label>${pick("lv-seed", "Graine de développement", Array.from({ length: 50 }, (_, i) => `<option value="${40000 + i}" ${i === 10 ? "selected" : ""}>${40000 + i}</option>`).join(""), "Hash")}</div>
   <div><label for="lv-limit">Durée</label>${pick("lv-limit", "Durée", '<option value="natural">Fin naturelle</option><option value="limited">1 500 pas</option>')}</div>
  </div>
 </section>
 <section class="card" id="lv-decisions" aria-label="Décision"><div id="lv-error" role="alert"></div><div id="lv-info"></div></section>
 <details id="lv-help"><summary>${icon("Info")} Comprendre le calcul local</summary>
 <p>Le navigateur décide sur le plateau visible. Le réseau classe les trois actions par valeur Q. Q07 et D0 peuvent modifier la proposition ou suivre un plan déjà choisi. A6 utilise uniquement la géométrie. Les pointillés indiquent le plan disponible avant le coup.</p>
 <p>Changer l’agent, la difficulté ou la graine redémarre en pause. Le plafond suspend la partie. Continuer conserve la mémoire et le tirage des pommes. Après 150 déplacements sans collecte, la partie est terminée.</p>
 <p>Hors commandes, utilisez Espace pour lire ou suspendre et les flèches gauche et droite pour reculer ou avancer. La cadence mesurée inclut le calcul et l’affichage.</p><small id="lv-id"></small></details>
</section>`;

const causes: Record<string, string> = {
  raw: "Proposition conservée",
  forced: "Aucun coup légal",
  win: "Dernière pomme",
  route: "Nouveau plan",
  follow: "Suivi du plan",
  fallback: "Solution de repli",
  avoid_trap: "Risque d’impasse",
  no_better_option: "Aucune meilleure option",
  protected: "Itinéraire protégé",
  defer: "Itinéraire écarté",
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
export function paint(frame: Frame) {
  const { state: s, decision: d } = frame;
  const canvas = $<HTMLCanvasElement>("lv-board");
  canvas.setAttribute(
    "aria-label",
    `Plateau 15 par 15, score ${s.score}, ${s.steps} pas joués`,
  );
  draw(canvas, s, d?.turn);
  if (!canvas.clientWidth || !d?.plan) return;
  const ctx = canvas.getContext("2d")!;
  let [x, y] = s.body[0],
    dir = s.direction;
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < d.plan.length; i++) {
    dir = facing(dir, Number(d.plan[i]));
    x += delta[dir][0];
    y += delta[dir][1];
    if (!i) ctx.moveTo(x + 0.5, y + 0.5);
    else ctx.lineTo(x + 0.5, y + 0.5);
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
export function present(f: Frame, cfg: Settings) {
  const { state: s, decision: d, interventions } = f;
  $("lv-score").textContent = fmt(s.score);
  $("lv-step").textContent = fmt(s.steps);
  $("lv-since").innerHTML = `${s.since}<small> / 150</small>`;
  const reason = s.end_reason
    ? reasons[s.end_reason]
    : f.capped
      ? "Plafond de 1 500 pas"
      : "";
  $("lv-end").hidden = !reason;
  $("lv-end").textContent = reason;
  const fill = fmt(
    (100 * s.body.length) / (s.width * s.height - s.obstacles.length),
    1,
  );
  $("lv-label").textContent =
    names[cfg.agent] + " · " + label[cfg.level] + " · " + cfg.seed;
  const summary = `<div class="lv-summary"><span>Remplissage <b>${fill} %</b></span>${cfg.agent.endsWith("Q07") || cfg.agent.endsWith("D0") ? `<span>Interventions <b>${interventions}</b></span>` : `<span>Déplacements <b>${fmt(s.moves)}</b></span>`}</div>`;
  if (!d) {
    $("lv-info").innerHTML =
      `<h2>${icon("Target")} ${reason}</h2><p>${f.capped ? "Continuer reprend le même parcours en fin naturelle." : `${fmt(s.score)} pommes en ${fmt(s.moves)} déplacements.`}</p>${summary}`;
    return;
  }
  const why = [
    d.invalid && d.reason !== "invalidated" ? "Plan abandonné" : "",
    causes[d.reason || d.cause],
    d.trigger ? "Recherche · " + triggers[d.trigger] : "",
    d.plan
      ? `${d.plan.length} coup${d.plan.length > 1 ? "s" : ""} prévu${d.plan.length > 1 ? "s" : ""}`
      : "",
  ].filter(Boolean);
  const changed = d.raw !== null && d.turn !== d.raw;
  $("lv-info").innerHTML =
    `<h2>${icon("Activity")} Prochain coup · pas ${fmt(s.steps + 1)}</h2>
 ${
   d.q && d.raw !== null
     ? `<div class="lv-proposal">Valeurs Q · le réseau propose <b>${actions[d.raw]}</b></div>
 <div class="lv-values">${d.q.map((v, i) => `<div class="${i === d.raw ? "lv-max" : ""}" title="${v}">${actions[i]}<b>${signed(v)}</b></div>`).join("")}</div>`
     : "<p>A6 explore les coups légaux sans réseau.</p>"
 }
 <div class="lv-direction ${changed ? "lv-change" : ""}">${icon(arrow[facing(s.direction, d.turn)])}<div><small>L’agent exécute${changed ? " · action modifiée" : ""}</small><b>${describeAction(s.direction, d.turn)}</b></div></div>
 <div class="lv-why">${why.join(" · ")}</div>
 ${summary}
 <div class="lv-details">${d.states + d.extra ? fmt(d.states + d.extra) + (d.states + d.extra === 1 ? " état · " : " états · ") : ""}${d.depth ? "Profondeur " + d.depth + " · " : ""}${fmt(d.compute, 2)} ms de calcul</div>`;
}
