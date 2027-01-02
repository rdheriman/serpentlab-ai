import {
  $,
  fmt,
  icon,
  label,
  describeAction,
  reasons,
  type Icon,
} from "../ui.ts";
import { draw } from "../board.ts";
import { route } from "../studio/display.ts";
import { maps, option } from "../studio/catalog.ts";
import { story, type Shot } from "./source.ts";
import type { Chapter, Identity } from "./catalog.ts";
export const title = (p: Identity) =>
  p.episodes !== null && p.family === "V1"
    ? fmt(p.episodes) + " épisodes"
    : p.steps
      ? fmt(p.steps) + " transitions"
      : "Recherche sans réseau";
const tool = (key: string, name: string, mark: Icon) =>
  `<button class="square" id="ev-${key}" title="${name}" aria-label="${name}">${icon(mark)}</button>`;
const speeds = [2, 5, 10, 20, 50];
const options = (a: number[], unit: string) =>
  a.map((n) => option(n, n + unit)).join("");
export const template = `
<div class="ev-top">
<select id="ev-format" aria-label="Format"><option value="standard">Standard · 3 min</option><option value="short">Découverte · 60 s</option><option value="full">Intégrale</option></select>
<select id="ev-list" aria-label="Sommaire"></select>
${tool("menu", "Parcours et transcription", "SlidersHorizontal")}
${tool("wide", "Plein écran", "Layers")}${tool("close", "Quitter", "X")}
</div>
<div id="ev-main">
<div class="ev-scene">
<div class="ev-stats"><b id="ev-agent"></b><strong id="ev-score"></strong></div>
<canvas id="ev-board" role="img"></canvas>
<div class="ev-stats"><span id="ev-step"></span><span id="ev-since"></span></div>
</div>
<div class="ev-copy">
<div class="ev-tag" id="ev-origin"></div>
<h2 id="ev-title"></h2>
<div id="ev-caption"></div>
<div id="ev-detail"></div>
<p id="ev-intro"></p>
<div id="ev-train"></div>
<div id="ev-graph"></div>
</div></div>
<div id="ev-end" hidden>
<div class="ev-tag">M08-D · Test indépendant · Fin naturelle</div>
<h2>Que gagne-t-on avec Q07 ?</h2>
<div id="ev-result"></div>
<div class="ev-actions"><button id="ev-direct" class="primary">Observer en direct</button><button id="ev-human">Jouer</button><button id="ev-again">Revoir</button></div></div>
<div id="ev-bottom">
<div class="ev-time"><span id="ev-time"></span><input type="range" min="0" max="180" step=".01" id="ev-seek" aria-label="Position dans le récit"><span id="ev-total"></span></div>
<div class="ev-actions">
${tool("prev", "Pas précédent", "StepBack")}${tool("play", "Lecture", "Play")}${tool("next", "Pas suivant", "StepForward")}
<button id="ev-see">Examiner ce coup</button>
<select aria-label="Vitesse" id="ev-speed">${options([0.5, 1, 2, 4], " ×")}</select>
<select aria-label="Cadence" id="ev-rate" hidden>${options(speeds, " pas/s")}</select>
<span id="ev-fps"></span>
</div></div>
<dialog class="ev-modal" id="ev-settings" aria-label="Parcours">
<div class="ev-actions"><h2>Mon parcours</h2>${tool("back", "Retour au lecteur", "X")}</div>
<div id="ev-options" hidden>
<label>Source<select id="ev-source"><option value="archive">Parties enregistrées</option><option value="live">En direct · depuis le départ</option></select></label>
<p id="ev-note"></p>
<div id="ev-map"><label>Niveau<select id="ev-level">${maps.levels.map((l) => option(l, label[l])).join("")}</select></label>
<label>Départ<select id="ev-seed">${options(maps.seeds, "")}</select></label></div>
<label>Famille<select id="ev-family"></select></label>
<select id="ev-queue" aria-label="Ordre de la file"></select>
<div class="ev-actions">${tool("up", "Monter", "ArrowUp")}${tool("down", "Descendre", "ArrowDown")}<button id="ev-remove">Retirer</button></div>
<select id="ev-addition" aria-label="Ajouter un agent"></select><button id="ev-add">Ajouter</button>
<button class="primary" id="ev-start">Lancer la file</button>
</div>
<label><input type="checkbox" id="ev-loop"> Répéter le parcours</label>
<button id="ev-load">Tout précharger</button><p id="ev-loaded" role="status"></p>
<details id="ev-text"><summary>Transcription du récit</summary><div></div></details>
</dialog>
<dialog class="ev-modal" id="ev-issue" aria-label="Chargement interrompu"><p id="ev-message"></p><button id="ev-retry">Réessayer</button><button id="ev-skip">Passer</button><button id="ev-exit">Quitter</button></dialog>
<div id="ev-info" role="status"></div>`;
export function result() {
  const { alone, assisted, gap, counts, n, wins, record } = story.result;
  $("ev-result").innerHTML =
    `<div class="ev-means"><div>T4 seul<b>${fmt(alone, 2)}</b></div><div>T4 + Q07<b>${fmt(assisted, 2)}</b></div><div>Gain apparié<b>+${fmt(gap, 2)}</b></div></div>
 <p>Pommes en moyenne sur ${n} parties par agent. Gain calculé avant arrondi.</p>
 <div class="ev-bars">${counts.map((v) => `<i style="width:${(v / n) * 100}%"></i>`).join("")}</div>
 <p>${counts[0]} améliorations · ${counts[1]} égalités · ${counts[2]} régressions</p>
 <p>Meilleure moyenne pour T4 + Q07. Record individuel de ${record} pommes pour T5 + D0. <b>${wins} victoire</b> pour les six agents.</p>`;
}
export function heading(c: Chapter, direct: boolean) {
  const p = story.profiles[c.actors.at(-1)!];
  $("ev-title").textContent = c.title;
  $("ev-agent").textContent = p.title;
  $("ev-origin").textContent =
    `${direct ? "Direct" : "Relecture · " + c.source} · ${label[c.level]} · ${c.seed}`;
  $("ev-train").textContent = title(p);
  $("ev-intro").textContent = c.intro;
  $("ev-graph").innerHTML = "";
  if (p.family !== "V1" || direct || !c.duration) return;
  const points = Object.values(story.profiles)
    .filter(
      (v) =>
        v.family === "V1" &&
        v.milestone! <= p.milestone! &&
        v.validation !== null,
    )
    .sort((a, b) => a.steps - b.steps);
  const list = points.map((v) => [
    6 + (v.steps / 1100000) * 284,
    69 - v.validation! * 1.9,
  ]);
  $("ev-graph").innerHTML =
    `<div class="ev-tag">Validation · 90 parties par modèle</div>
 <svg aria-hidden="true" viewBox="0 0 300 76"><path d="M5 4V70H296" fill="none" stroke="var(--line)"/>
 <polyline points="${list.map((v) => v.join(",")).join(" ")}" stroke="var(--green)" stroke-width="2" fill="none"/>
 ${list.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="var(--green)"/>`).join("")}</svg>
 <b>${points
   .slice(-2)
   .map((v) => v.title + " · " + fmt(v.validation!, 2))
   .join(" → ")}</b> <small>pommes</small>`;
}
export function paint(
  frames: Shot[],
  caption: string,
  inspect: boolean,
  proposal: boolean,
) {
  const { state: s, decision: d } = frames.at(-1)!,
    canvas = $<HTMLCanvasElement>("ev-board"),
    pair = frames.length === 2;
  $("ev-score").textContent = pair
    ? `Seul ${frames[0].state.score} · Q07 ${s.score}`
    : `${s.score} pomme${s.score === 1 ? "" : "s"}`;
  $("ev-step").textContent = fmt(s.steps) + " pas joués";
  $("ev-since").textContent = `Sans collecte · ${s.since}/150`;
  $("ev-caption").textContent = caption;
  const show = inspect || !proposal;
  const line = (v: number) => describeAction(s.direction, v);
  const status =
    pair && frames[0].state.steps === 1500 && s.steps === 1500 && !inspect
      ? "Plafond · 1 500 pas"
      : s.end_reason
        ? reasons[s.end_reason]
        : d
          ? `Pas ${s.steps + 1} · ${line(show ? d.turn : (d.raw ?? d.turn))}`
          : "";
  $("ev-detail").innerHTML =
    `<b>${status}</b>` +
    (d && show && d.plan
      ? ` · Plan de ${d.plan.length} coup${d.plan.length > 1 ? "s" : ""}`
      : "") +
    (inspect && d
      ? `<p>${d.raw !== null ? "Le réseau propose · " + line(d.raw) : "Planificateur sans réseau"}<br>L’agent exécute · ${line(d.turn)}</p>`
      : "") +
    (d?.q && (inspect || (!pair && s.steps < 25))
      ? `<div>Q · ${d.q.map((q, i) => ["Droit", "G.", "D."][i] + " " + fmt(q, 3)).join(" · ")}</div>`
      : "");
  canvas.setAttribute(
    "aria-label",
    `${s.steps} pas, ${s.score} pommes. ${status}`,
  );
  draw(
    canvas,
    s,
    pair && s.steps === 1500
      ? undefined
      : show
        ? d?.turn
        : (d?.raw ?? undefined),
  );
  if (show && d?.plan && (!pair || s.steps !== 1500)) route(canvas, s, d.plan);
}
