import { links, Verification } from "./api.ts";
import "./style.css";
import { draw } from "./board.ts";
import { commands, restart } from "./commands.ts";
import {
  catalogue,
  json,
  type Catalogue,
  type Examples,
  type Scene,
} from "./data.ts";
import { Lab, Match } from "./game.ts";
import { Inspector } from "./inspector.ts";
import { layout } from "./layout.ts";
import { $, fmt, icon, options, reasons, titles, dir } from "./ui.ts";

document.body.innerHTML = layout;
const lab = new Lab(),
  inspector = new Inspector(lab);
const verification = new Verification(lab);
const canvas = $<HTMLCanvasElement>("board"),
  model = $<HTMLSelectElement>("model"),
  scene = $<HTMLSelectElement>("scene"),
  seed = $<HTMLInputElement>("seed");
let examples: Examples | undefined, data: Catalogue | undefined;
let recording: Pick<import("./replay.ts").Replay, "sync" | "pause"> | undefined;
let studio: import("./studio/studio.ts").Studio | undefined;
let deferred = import.meta.env.MODE === "live";
const paint = () =>
  draw(
    canvas,
    lab.game.state,
    lab.view === "watch" ? lab.prediction?.action : undefined,
    lab.view === "watch" && inspector.panel === "vision",
  );
new ResizeObserver(paint).observe(canvas);
// A direct story link has no need for the background game or its CPU runtime.
let storyFirst =
  import.meta.env.MODE === "evolution" &&
  /^#(evolution|integrale)(?:\/|$)/.test(location.hash);
function render() {
  if (storyFirst) return;
  verification.render(data);
  const { view, game: g, playing, busy } = lab,
    s = g.state,
    watch = view === "watch",
    arena = watch || view === "human";
  document.body.dataset.view = view;
  $("title").textContent = titles[view];
  $("scene-tools").hidden = !watch;
  $("status").hidden = !arena;
  if (!studio || arena) $("metrics").hidden = arena;
  const recorded = studio?.sync(view) ?? recording?.sync(watch) ?? false;
  $("game").hidden = !arena || recorded;
  for (const b of document.querySelectorAll<HTMLElement>("nav [data-view]"))
    b.setAttribute("aria-current", b.dataset.view === view ? "page" : "false");
  if (recorded) return;
  if (deferred && view !== "human") {
    deferred = false;
    void init();
    return;
  }
  if (!arena) {
    void inspector.render();
    void import("./metrics.ts").then(({ metrics }) => {
      if (lab.view === view) return metrics(view, data);
    });
    return;
  }
  const loading = watch && (busy || (!lab.prediction && !s.end_reason));
  $("status").textContent = playing
    ? "En cours"
    : s.end_reason
      ? "Terminée"
      : loading
        ? lab.error
          ? "Indisponible"
          : "Chargement"
        : "En pause";
  $("status").classList.toggle("live", playing);
  $("score").textContent = fmt(s.score);
  $("steps").textContent = fmt(s.steps);
  $("since").innerHTML = `${s.since}<small> / 150</small>`;
  canvas.setAttribute(
    "aria-label",
    `Terrain de ${s.width} par ${s.height}, cap ${dir[s.direction]}, tête en colonne ${s.body[0][0] + 1}, ligne ${s.body[0][1] + 1}`,
  );
  paint();
  $("end").hidden = !s.end_reason;
  $("reason").textContent = s.end_reason ? reasons[s.end_reason] : "";
  const retry = watch && !busy && !lab.prediction && !s.end_reason;
  $("feedback").textContent = watch ? lab.error : "";
  const toggle =
    document.querySelector<HTMLButtonElement>("[data-cmd=toggle]")!;
  toggle.innerHTML = playing
    ? icon("Pause") + " Pause"
    : retry
      ? icon("RefreshCw") + " Réessayer"
      : icon("Play") + (watch ? " Lecture" : s.steps ? " Reprendre" : " Jouer");
  toggle.disabled = !!s.end_reason || (busy && !playing);
  document.querySelector<HTMLButtonElement>("[data-cmd=back]")!.disabled =
    playing || busy || !g.previous.length;
  document.querySelector<HTMLButtonElement>("[data-cmd=next]")!.disabled =
    playing || loading || !!s.end_reason;
  for (const b of document.querySelectorAll<HTMLElement>(
    "[data-speed],[data-level]",
  ))
    b.setAttribute(
      "aria-pressed",
      String(
        b.dataset.level === g.level || Number(b.dataset.speed) === g.speed,
      ),
    );
  if (
    document.activeElement !== seed &&
    document.activeElement !== $("apply")
  ) {
    seed.value = String(g.seed);
    $("apply").hidden = true;
    seed.setCustomValidity("");
  }
  scene.disabled = !examples || (busy && !playing);
  scene.value = g.scene ?? "free";
  $("free").hidden = !g.scene;
  model.disabled = !data;
  if (lab.model) {
    model.value = lab.model.model_id;
    const m = lab.model;
    $("model-info").textContent =
      (m.milestone === null ? "Référence historique" : "G" + m.milestone) +
      " · " +
      fmt(m.transitions) +
      " transitions";
  }
  void inspector.render();
}
lab.notify = render;
// Laisser Espace aux volets natifs, même dans la vue de jeu.
document.body.addEventListener("keydown", (event) => {
  if (
    event.code === "Space" &&
    event.target instanceof HTMLElement &&
    event.target.closest("summary")
  )
    event.stopPropagation();
});
commands(lab, canvas);
seed.onfocus = () => {
  if (lab.playing) lab.pause();
};
seed.oninput = () => {
  seed.setCustomValidity("");
  $("apply").hidden = seed.value === String(lab.game.seed);
};
$("seed-form").onsubmit = (e) => {
  e.preventDefault();
  const n = Number(seed.value);
  if (n > 4294967295) {
    seed.setCustomValidity("La valeur maximale est 4 294 967 295.");
    seed.reportValidity();
    return;
  }
  seed.blur();
  $("apply").blur();
  restart(lab, lab.game.level, n);
};
model.onchange = () => lab.choose(data!.models[model.value]);
$("free").onclick = () => restart(lab, lab.watch.level, lab.watch.seed);
async function show(scene: Scene) {
  const example = examples!.examples[scene],
    pilot = data!.models[example.model_id];
  if (!pilot || pilot.model_id !== data!.aliases.best)
    throw Error("Modèle de démonstration introuvable");
  await lab.example(scene, example, pilot);
}
scene.onchange = () => {
  const choice = scene.value;
  if (choice === "free") {
    $("free").click();
    return;
  }
  lab.pause();
  if (
    !lab.watch.scene &&
    lab.watch.state.steps &&
    !lab.watch.state.end_reason &&
    !confirm("Remplacer la partie par cet exemple ?")
  )
    return;
  void show(choice as Scene);
};
function theme(light: boolean) {
  document.documentElement.classList.toggle("light", light);
  $("theme").innerHTML = icon(light ? "Moon" : "Sun");
}
try {
  theme(localStorage.getItem("theme") === "light");
} catch {
  theme(false);
}
$("theme").onclick = () => {
  const light = !document.documentElement.classList.contains("light");
  theme(light);
  try {
    localStorage.setItem("theme", light ? "light" : "dark");
  } catch {
    /* Private browsing may disable storage. */
  }
};
$("about").onclick = () => {
  recording?.pause();
  studio?.pause();
  lab.pause();
  $<HTMLDialogElement>("info").showModal();
};
links();
$("phases").onclick = () => {
  $<HTMLDialogElement>("info").close();
  lab.switchTo("learning");
};
async function init(generation?: string) {
  lab.busy = true;
  render();
  const initial = lab.revision;
  try {
    data = await catalogue();
    inspector.data = data;
    model.innerHTML = options(data);
    lab.model = data.models[data.aliases.best];
    examples = await json<Examples>(data.data.examples);
    if (
      examples.step_origin !== 1 ||
      examples.rules_version !== data.rules_version
    ) {
      examples = undefined;
      throw Error("Exemples incompatibles");
    }
    if (lab.revision === initial && lab.view === "watch" && generation)
      lab.choose(data.models[generation]);
    else if (lab.revision === initial && lab.view === "watch")
      await show("detour");
    else if (lab.view === "watch" && !lab.prediction) await lab.refresh();
    else {
      lab.busy = false;
      render();
    }
  } catch {
    lab.busy = false;
    lab.error =
      "Catalogue ou exemples indisponibles. Vous pouvez jouer en mode humain.";
    render();
  }
}
if (import.meta.env.MODE === "m09") {
  const { Replay } = await import("./replay.ts");
  recording = new Replay(() => (lab.playing ? lab.pause() : render()));
}
if (import.meta.env.MODE === "studio" || import.meta.env.MODE === "evolution") {
  const { Studio } = await import("./studio/studio.ts");
  studio = new Studio(lab, (id, setup) => {
    lab.cancel();
    lab.view = "watch";
    if (id && setup) {
      lab.watch = new Match(setup.level, setup.seed);
      lab.prediction = undefined;
    }
    if (!data) void init(id);
    else if (id) lab.choose(data.models[id]);
    else render();
  });
  render();
  if (import.meta.env.MODE === "evolution") {
    const { install } = await import("./evolution/index.ts");
    install(lab, studio);
    if (storyFirst) {
      const box = $<HTMLDialogElement>("evolution");
      const resume = () => {
        if (box.open) return;
        box.removeEventListener("close", resume);
        storyFirst = false;
        render();
      };
      box.addEventListener("close", resume);
      resume();
    }
  }
} else if (import.meta.env.MODE === "live") {
  const { Live } = await import("./live/live.ts");
  recording = new Live(() => (lab.playing ? lab.pause() : render()));
  render();
} else void init();
