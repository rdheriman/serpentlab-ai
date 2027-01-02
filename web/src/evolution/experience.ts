import { describeAction, $, fmt, icon, reasons } from "../ui.ts";
import type { Lab } from "../game.ts";
import { draw } from "../board.ts";
import type { Studio } from "../studio/studio.ts";
import { ids, maps, option } from "../studio/catalog.ts";
import type { Timeline } from "../studio/timeline.ts";
import { story } from "./source.ts";
import { title } from "./script.ts";
import "./experience.css";
const pref = "serpentlab.display.v1";
function setting() {
  try {
    const data = JSON.parse(localStorage.getItem(pref) ?? "{}");
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}
export function experience(lab: Lab, studio: Studio) {
  const body = document.body;
  const toolbar = $("sl-toolbar"),
    launch = $("ev-launch");
  const compact = matchMedia("(max-height:690px) and (orientation:portrait)");
  const adjust = () => {
    if (compact.matches) document.querySelector(".tools")!.prepend(launch);
    else toolbar.append(launch);
  };
  compact.addEventListener("change", adjust);
  adjust();
  const prefs = setting();
  const sheet = document.createElement("dialog");
  sheet.id = "ev-summary";
  sheet.className = "ev-modal";
  body.append(sheet);
  const open = (name: string, text: string) => {
    studio.pause();
    lab.pause();
    sheet.innerHTML = `<div class="ev-actions"><h2 id="ev-label">${name}</h2><button class="square" aria-label="Fermer">${icon("X")}</button></div>${text}`;
    sheet.setAttribute("aria-labelledby", "ev-label");
    sheet.querySelector("button")!.onclick = () => sheet.close();
    sheet.showModal();
  };
  const player = $("sl-player");
  $("sl-jumps").insertAdjacentHTML(
    "afterbegin",
    `<select id="ev-events" aria-label="Événements connus"></select>`,
  );
  $("sl-jumps").insertAdjacentHTML(
    "beforeend",
    `<button class="flat" id="ev-describe">${icon("Eye")}Résumé</button><button class="flat" id="ev-fold" aria-controls="sl-read0 sl-read1"></button>`,
  );
  $("sl-guide").insertAdjacentHTML(
    "beforeend",
    `<p>Les trois Q estiment les retours futurs, avec priorité au premier maximum en précision float32. Une recherche peut confirmer ou modifier le choix. Les pointillés indiquent les coups encore prévus. Une position inattendue ou une collecte peut interrompre le suivi.</p><p>Une transition correspond à un pas, un épisode à une partie d’entraînement. Une initialisation fixe les poids de départ. La moyenne équilibrée donne autant de poids à chaque niveau.</p>
 <button id="ev-defaults">Réinitialiser mes préférences</button>`,
  );
  const panel = document.createElement("div");
  panel.id = "ev-inspection";
  $("sl").append(panel);
  panel.append($("sl-read0"), $("sl-read1"));
  const human = document.querySelector("#game .config")!;
  human.insertAdjacentHTML(
    "beforebegin",
    `<div id="ev-personal" class="card">
 <h2>${icon("Gamepad2")}Ma partie</h2><div class="ev-actions"><button id="ev-review">Derniers coups</button><button id="ev-hand"></button><button id="ev-startover">Même départ</button><button id="ev-other">Autre départ</button></div>
 <p>Flèches, ZQSD ou glissement sur le plateau. Le chevron indique la queue.</p></div>`,
  );
  const btn = (id: string) => $<HTMLButtonElement>("ev-" + id);
  const jump = (v: string) =>
    document
      .querySelector<HTMLButtonElement>('#game button[data-cmd="' + v + '"]')!
      .click();
  btn("startover").onclick = () => jump("replay");
  btn("other").onclick = () => jump("other");
  btn("review").onclick = () => {
    const states = [...lab.human.previous.slice(-20), lab.human.state];
    open(
      "Derniers coups",
      `<canvas id="ev-past"></canvas><p id="ev-note-past"></p><input id="ev-past-time" type="range" aria-label="Pas joué" min="0" max="${states.length - 1}" value="${states.length - 1}">`,
    );
    const slider = $<HTMLInputElement>("ev-past-time");
    const render = () => {
      const s = states[slider.valueAsNumber];
      draw($<HTMLCanvasElement>("ev-past"), s);
      $("ev-note-past").textContent =
        `Pas ${s.steps} · ${s.score} pommes · ${s.end_reason ? reasons[s.end_reason] : s.since + " / 150 sans collecte"}`;
    };
    slider.oninput = render;
    render();
  };
  const sync = () => {
    body.classList.toggle("left-pad", !!prefs.left);
    body.classList.toggle("folded", !!prefs.fold);
    btn("fold").textContent = prefs.fold
      ? "Afficher la décision"
      : "Replier la décision";
    btn("fold").setAttribute("aria-expanded", String(!prefs.fold));
    btn("hand").textContent = prefs.left ? "Croix à gauche" : "Croix à droite";
    btn("hand").setAttribute("aria-pressed", String(!!prefs.left));
  };
  const save = () => {
    sync();
    try {
      localStorage.setItem(pref, JSON.stringify(prefs));
    } catch {
      /* Session only. */
    }
  };
  for (const [id, k] of [
    ["hand", "left"],
    ["fold", "fold"],
  ])
    btn(id).onclick = () => {
      prefs[k] = !prefs[k];
      save();
    };
  const events = $<HTMLSelectElement>("ev-events");
  events.onchange = () => {
    if (events.value !== "") studio.jump(Number(events.value));
    events.selectedIndex = 0;
  };
  const speeds = [2, 5, 10, 20, 50];
  const seen = new WeakSet<Timeline>();
  btn("defaults").onclick = () => {
    Object.assign(prefs, { fold: false, left: false, speed: 10, path: true });
    save();
    for (const id of ["sl-speed", "sl-path"]) {
      const control = $<HTMLInputElement>(id);
      if (id === "sl-speed") control.value = "10";
      else control.checked = true;
      control.dispatchEvent(new Event("change"));
    }
    if (document.documentElement.classList.contains("light"))
      $("theme").click();
  };
  $("sl-speed").addEventListener("change", () => {
    prefs.speed = Number($<HTMLSelectElement>("sl-speed").value);
    save();
  });
  $("sl-path").addEventListener("change", () => {
    prefs.path = $<HTMLInputElement>("sl-path").checked;
    save();
  });
  btn("describe").onclick = () => {
    const t = studio.timeline;
    open(
      "État des plateaux",
      t.frames
        .map(
          ({ state: s, decision: d }, i) =>
            `<h3>${story.profiles[t.setup.players[i]].title}</h3><p>${fmt(s.steps)} pas joués · ${s.score} pommes · tête en colonne ${s.body[0][0] + 1}, ligne ${s.body[0][1] + 1} · ${s.since} pas sans collecte</p><p>${s.target ? "Pomme en colonne " + (s.target[0] + 1) + ", ligne " + (s.target[1] + 1) : "Aucune pomme"} · ${d ? "Pas " + (s.steps + 1) + " · " + describeAction(s.direction, d.turn) : s.end_reason ? reasons[s.end_reason] : "Plafond"}</p>`,
        )
        .join(""),
    );
  };
  let last = "";
  studio.onTimeline = (t) => {
    if (!seen.has(t)) {
      seen.add(t);
      if (speeds.includes(prefs.speed)) t.speed = prefs.speed;
      t.path = prefs.path !== false;
      $<HTMLSelectElement>("sl-speed").value = String(t.speed);
      $<HTMLInputElement>("sl-path").checked = t.path;
    }
    const key = [
      t.mode,
      t.scene,
      t.first,
      t.apples.size,
      t.edits.size,
      t.ends,
      t.limited,
      t.known >= 1500,
      t.setup.players,
    ].join("/");
    if (key === last) return;
    last = key;
    const marks: [number, string][] = [];
    if (t.first) marks.push([t.first - 1, "Avant le désaccord"]);
    if (t.max >= 1500) marks.push([1500, "Plafond"]);
    t.apples.forEach((n) => marks.push([n, "Collecte"]));
    t.edits.forEach((n) => marks.push([n, "Intervention au pas " + (n + 1)]));
    t.ends.forEach((n, i) => marks.push([n, "Fin " + (i ? "B" : "A")]));
    const choices = marks
      .filter(([n]) => n <= t.max)
      .sort((a, b) => a[0] - b[0]);
    events.innerHTML =
      option("", "Événements · " + choices.length) +
      choices.map(([n, v]) => option(n, fmt(n) + " · " + v)).join("");
    events.disabled = !choices.length;
  };
  studio.onTimeline(studio.timeline, false);
  const family = Object.values(story.profiles).sort(
    (a, b) => a.family.localeCompare(b.family) || a.steps - b.steps,
  );
  const library = document.createElement("details");
  library.id = "ev-library";
  library.innerHTML = `<summary>${icon("Layers")} Agents, générations et capacités</summary>
 <p>Un épisode est une partie d’entraînement. Une transition est un pas. Le prototype suit une expérience séparée.</p>
 <select id="ev-profile" aria-label="Fiche du modèle">${[
   ...new Set(family.map((p) => p.family)),
 ]
   .map(
     (f) =>
       `<optgroup label="${f}">${family
         .filter((p) => p.family === f)
         .map((p) => option(p.id, p.title))
         .join("")}</optgroup>`,
   )
   .join("")}</select>
 <p id="ev-profile-info"></p><button id="ev-follow">Observer ce modèle</button>`;
  $("sl-study").after(library);
  const list = $<HTMLSelectElement>("ev-profile");
  const profile = () => {
    const p = story.profiles[list.value];
    $("ev-profile-info").textContent = [
      p.title,
      title(p),
      p.inputs
        ? p.inputs + " entrées · " + p.policy
        : "Planificateur sans réseau",
      p.plan ? "Suivi de plan" : "",
      p.validation === null
        ? ""
        : "Validation · " + fmt(p.validation, 2) + " pommes",
      p.live ? "Disponible" : "Poids indisponibles",
    ]
      .filter(Boolean)
      .join(" · ");
    btn("follow").disabled = !p.live;
  };
  list.onchange = profile;
  profile();
  $("metrics").addEventListener("click", (event) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-card]")
      ?.dataset.card;
    if (!id) return;
    list.value = id;
    profile();
    library.open = true;
    list.focus();
  });
  btn("follow").onclick = () => studio.observe(list.value);
  const link = () => {
    const [tag, id, l, n, ...extra] = location.hash.split("/");
    if (tag === "#direct") {
      const agent = ids.find((v) => v === id),
        level = maps.levels.find((v) => v === l),
        seed = maps.seeds.find((v) => String(v) === n);
      if (agent && level && seed && !extra.length)
        studio.openLive(agent, level, seed);
      else
        open(
          "Départ indisponible",
          "<p>Choisissez un agent disponible, une difficulté officielle et un départ de 40000 à 40049.</p>",
        );
    }
    if (tag === "#jouer") lab.switchTo("human");
  };
  addEventListener("hashchange", link);
  link();
  sync();
  player.setAttribute("aria-label", "Lecture et chronologie");
}
