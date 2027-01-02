import "./studio.css";
import { $, fmt, icon, label } from "../ui.ts";
import type { Lab, View } from "../game.ts";
import type { Agent } from "../live/model.ts";
import type { Level } from "../engine.ts";
import { ids, type Mode, type Setup, type Scene } from "./catalog.ts";
import { Timeline, type Sample } from "./timeline.ts";
import {
  layout,
  configure,
  heading,
  paint,
  show,
  syncSelect,
} from "./display.ts";

const button = (name: string) => $<HTMLButtonElement>("sl-" + name);
const select = (name: string) => $<HTMLSelectElement>("sl-" + name);
const slider = () => $<HTMLInputElement>("sl-seek");
export class Studio {
  private modes = {
    solo: new Timeline("solo"),
    race: new Timeline("race"),
    replay: new Timeline("replay"),
  };
  private mode: Mode | "legacy" = "solo";
  private game = this.modes.solo;
  private view?: View;
  private lab: Lab;
  private legacy: (model?: string, setup?: Setup) => void;
  private token = 0;
  private timer = 0;
  private animation = 0;
  private due = 0;
  private ticks: number[] = [];
  private reading = false;
  private waiting = false;
  private study?: import("./study.ts").Study;
  onTimeline?: (t: Timeline, playing: boolean) => void;
  observe(id: string) {
    const agent = ids.find((v) => v === id);
    if (agent)
      this.openLive(
        agent,
        this.modes.solo.setup.level,
        this.modes.solo.setup.seed,
      );
    else this.history(id);
  }
  get timeline() {
    return this.game;
  }
  get inspectingAllowed() {
    return this.active && !this.waiting && !this.reading;
  }
  get playing() {
    return this.reading;
  }
  jump(step: number) {
    this.seek(step);
  }
  openLive(agent: Agent, level: Level, seed: number) {
    const t = this.modes.solo;
    if (
      !ids.includes(agent) ||
      !["0x1", "8x1", "4x3"].includes(level) ||
      !Number.isInteger(seed) ||
      seed < 40000 ||
      seed > 40049
    )
      return;
    if (
      t.setup.players[0] !== agent ||
      level !== t.setup.level ||
      seed !== t.setup.seed
    ) {
      if (!this.approve(t)) return;
      t.reset({ players: [agent], level, seed });
    }
    this.change("solo");
  }
  private get active() {
    return this.view === "watch" && this.mode !== "legacy";
  }
  constructor(lab: Lab, legacy: (model?: string, setup?: Setup) => void) {
    this.lab = lab;
    this.legacy = legacy;
    document.body.classList.add("studio");
    document.querySelector("main")!.insertAdjacentHTML("afterbegin", layout);
    for (const b of document.querySelectorAll<HTMLButtonElement>(
      "button[data-mode]",
    ))
      b.onclick = () => this.change(b.dataset.mode as Mode);
    button("demo").title = "Voir la première intervention";
    button("demo").setAttribute("aria-label", button("demo").title);
    button("demo").onclick = () => {
      this.change("replay", "detour");
    };
    button("legacy").onclick = () => this.history();
    button("prev").onclick = () => this.seek(this.game.clock - 1);
    button("next").onclick = () => this.seek(this.game.clock + 1);
    button("play").onclick = () => this.toggle();
    button("reset").onclick = () => this.reset();
    button("first").onclick = () => this.seek(this.game.first - 1);
    button("apple").onclick = () =>
      this.seek(this.game.event(this.game.apples));
    button("edit").onclick = () => this.seek(this.game.event(this.game.edits));
    button("last").onclick = () =>
      this.seek(Math.max(0, this.game.ends[this.game.side] - 5));
    for (const side of [0, 1])
      button("side" + side).onclick = () => {
        if (this.reading) this.pause();
        this.game.side = side;
        show(this.game);
        this.controls();
      };
    slider().oninput = () => this.seek(slider().valueAsNumber);
    $<HTMLInputElement>("sl-path").onchange = () => {
      this.game.path = $<HTMLInputElement>("sl-path").checked;
      paint(this.game);
    };
    select("speed").onchange = () => {
      this.game.speed = Number(select("speed").value);
      this.ticks = [];
      this.due = performance.now();
      if (this.reading && !this.waiting) this.schedule();
    };
    $("sl-picks").onchange = (e) =>
      this.configure((e.target as HTMLSelectElement).id);
    $("sl-picks").onclick = (e) => {
      if ((e.target as Element).closest("#sl-run")) this.rerun();
    };
    const pause = () => {
      if (this.active && this.reading) this.pause();
    };
    for (const name of ["blur", "pagehide"])
      window.addEventListener(name, pause);
    document.addEventListener("visibilitychange", pause);
    matchMedia("(orientation: portrait)").addEventListener("change", pause);
    document.addEventListener(
      "keydown",
      (e) => {
        if (
          !this.active ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          document.querySelector("dialog[open]") ||
          (e.target as Element).closest("select,input,button,summary,a")
        )
          return;
        if (["Space", "ArrowLeft", "ArrowRight"].includes(e.code)) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            if (e.code === "Space") this.toggle();
            else
              this.seek(this.game.clock + (e.code === "ArrowRight" ? 1 : -1));
          }
        }
      },
      true,
    );
    new ResizeObserver(() => {
      if (this.active) paint(this.game);
    }).observe($("sl"));
  }
  sync(view: View) {
    const switched = view !== this.view;
    if (switched) {
      this.pause();
      this.view = view;
      this.study?.leave();
    }
    const stats = view === "compare" || view === "learning";
    $("sl-study").hidden = !stats;
    $("sl-toolbar").hidden = view !== "watch";
    $("sl").hidden = !this.active;
    document.body.dataset.studio = this.active
      ? "play"
      : stats
        ? "study"
        : view === "human"
          ? "human"
          : "legacy";
    document.querySelector<HTMLElement>(".headline")!.hidden =
      this.active || stats;
    if (this.active || stats) $<HTMLButtonElement>("verify").disabled = true;
    if (
      this.active &&
      (switched ||
        (!this.waiting && !this.game.frames.length && !this.game.error))
    )
      this.enter();
    if (stats && switched) void this.data(view);
    if ((stats && switched) || this.active) $("metrics").hidden = true;
    return stats || this.active;
  }
  private async data(view: "compare" | "learning") {
    try {
      const { Study } = await import("./study.ts");
      if (this.view !== view) return;
      this.study ??= new Study((mode, agent) => {
        if (mode === "race") {
          this.change("race");
          return;
        }
        if (!agent) return;
        if (!ids.includes(agent as Agent)) {
          this.history(agent);
          return;
        }
        const t = this.modes.solo;
        if (t.setup.players[0] !== agent) {
          if (!this.approve(t)) return;
          t.reset({ ...t.setup, players: [agent as Agent] });
        }
        this.change("solo");
      });
      await this.study.open(view);
    } catch {
      if (this.view === view)
        $("sl-study").textContent =
          "Mesures indisponibles. Vérifiez les ressources locales.";
    }
  }
  private history(id?: string) {
    this.pause();
    if (
      id &&
      this.lab.watch.state.steps &&
      !this.lab.watch.state.end_reason &&
      !confirm("Remplacer la partie du labo V1 ?")
    ) {
      if (this.active) syncSelect(this.game);
      return;
    }
    this.mode = "legacy";
    this.view = undefined;
    for (const el of document.querySelectorAll("button[data-mode]"))
      el.setAttribute("aria-pressed", "false");
    button("demo").hidden = false;
    this.legacy(id, this.modes.solo.setup);
  }
  private change(mode: Mode, scene?: Scene) {
    this.pause();
    this.lab.cancel();
    this.mode = mode;
    this.game = this.modes[mode];
    this.view = undefined;
    if (scene) {
      this.game.reset(this.game.setup);
      this.game.scene = scene;
    }
    this.lab.view = "watch";
    this.lab.notify();
  }
  private enter() {
    const t = this.game;
    $("sl").dataset.mode = t.mode;
    $("sl").dataset.side = String(t.side);
    for (const el of document.querySelectorAll<HTMLElement>(
      "button[data-mode]",
    ))
      el.setAttribute("aria-pressed", String(el.dataset.mode === t.mode));
    configure(t);
    this.header();
    this.ticks = [];
    if (!t.frames.length) {
      if (t.mode === "replay") void this.replay(t.scene);
      else this.start();
    } else {
      show(t);
      this.controls();
    }
  }
  private header() {
    const t = this.game;
    heading(t);
    $("sl-caption").textContent =
      label[t.setup.level] + " · Graine " + t.setup.seed;
  }
  private approve(t: Timeline) {
    return (
      !t.destructive || confirm("Remplacer cette partie et sa progression ?")
    );
  }
  private reset() {
    this.pause();
    const t = this.game;
    if (t.mode === "replay") {
      this.seek(0);
      return;
    }
    if (this.approve(t)) {
      t.reset(t.setup);
      this.start();
    }
  }
  private start() {
    const t = this.game;
    this.ticks = [];
    this.header();
    syncSelect(t);
    if (!ids.length) {
      this.fail(
        "Catalogue d’agents absent ou altéré. Le labo V1 et le jeu humain restent accessibles.",
      );
      return;
    }
    this.request(0);
  }
  private configure(id: string) {
    this.pause();
    const t = this.game;
    if (id === "sl-scene") {
      void this.replay(select("scene").value as Scene);
      return;
    }
    if (id === "sl-limit") {
      t.limited = select("limit").value === "limited";
      if (t.frames.length) this.request(Math.min(t.clock, t.max));
      else if (t.mode !== "replay") this.start();
      else void this.replay(t.scene);
      return;
    }
    const a = select("a").value as Agent;
    if (!ids.includes(a)) {
      syncSelect(t);
      this.history(a);
      return;
    }
    const players = [a];
    if (t.mode === "race") {
      const b = select("b").value as Agent;
      players.push(b);
      if (a === b)
        players[id === "sl-a" ? 1 : 0] = t.setup.players[id === "sl-a" ? 0 : 1];
    }
    const setup = {
      players,
      level: select("level").value as Level,
      seed: Number(select("seed").value),
    };
    if (!this.approve(t)) {
      syncSelect(t);
      return;
    }
    t.reset(setup);
    this.start();
  }
  private rerun() {
    const race = this.modes.race;
    this.pause();
    if (!this.approve(race)) return;
    race.reset({ ...this.game.setup, players: [...this.game.setup.players] });
    race.limited = this.game.limited;
    this.change("race");
  }
  private async replay(scene: Scene) {
    this.pause();
    const ticket = this.token,
      t = this.game;
    this.waiting = true;
    try {
      const pending = t.open(scene);
      this.controls();
      if ((await pending) && ticket === this.token && this.active) {
        this.header();
        syncSelect(t);
        this.ticks = [];
        this.request(Math.min(t.first - 1, t.max));
      }
    } catch {
      if (ticket === this.token)
        this.fail(
          "Relecture absente ou incohérente. Choisissez une autre scène ou revenez au direct.",
        );
    }
  }
  private request(n: number) {
    const t = this.game,
      token = ++this.token;
    this.waiting = true;
    if (!t.frames.length) this.controls();
    void t
      .read(n)
      .then((sample) => {
        if (token !== this.token || !this.active) return;
        this.animation = requestAnimationFrame(() => {
          if (token !== this.token || !this.active) return;
          this.render(n, sample);
        });
      })
      .catch((e: unknown) => {
        if (token === this.token)
          this.fail(e instanceof Error ? e.message : "Calcul indisponible.");
      });
  }
  private render(n: number, sample: Sample) {
    const t = this.game;
    this.waiting = false;
    const now = performance.now();
    if (this.reading && n === t.clock + 1) {
      this.ticks.push(now);
      if (this.ticks.length > t.speed + 1) this.ticks.shift();
    }
    t.commit(n, sample.frames);
    if (t.terminal || t.capped) this.reading = false;
    show(t);
    this.controls();
    const el = $("sl");
    el.dataset.worker = sample.worker.join(",");
    el.dataset.reply = String(sample.received - sample.start);
    el.dataset.render = String(performance.now() - sample.start);
    if (this.reading) this.schedule();
  }
  private fail(msg: string) {
    this.game.error = msg;
    this.pause();
  }
  private controls() {
    if (!this.active || !$("sl-play")) return;
    const t = this.game,
      ready = !!t.frames.length && !t.error;
    $("sl").dataset.ready = String(ready);
    $("sl-alert").textContent = t.error;
    const s = $("sl-status");
    const status = t.error
      ? "Indisponible"
      : !ready
        ? "Chargement…"
        : this.reading
          ? "En cours"
          : t.capped
            ? "Plafond"
            : t.terminal
              ? "Terminée"
              : "En pause";
    if (s.textContent !== status) s.textContent = status;
    s.classList.toggle("live", this.reading);
    button("play").disabled = !ready;
    button("reset").disabled = !ready;
    const html = this.reading
      ? icon("Pause") + " Pause"
      : t.terminal
        ? icon("RotateCcw") + " Rejouer"
        : icon("Play") +
          (t.capped ? " Continuer" : t.clock ? " Reprendre" : " Lancer");
    if (button("play").dataset.text !== html) {
      button("play").innerHTML = html;
      button("play").dataset.text = html;
    }
    button("next").disabled = !ready || this.reading || t.terminal || t.capped;
    button("prev").disabled = !ready || this.reading || !t.clock;
    button("first").disabled = !ready || !t.first || t.first - 1 > t.max;
    button("edit").disabled = t.event(t.edits) === undefined;
    button("apple").disabled = t.event(t.apples) === undefined;
    button("last").disabled = !(t.ends[t.side] <= t.max);
    if (button("run")) button("run").disabled = !ready;
    const pos = slider();
    pos.disabled = !t.max || !ready;
    pos.max = String(t.max || 1);
    pos.value = String(t.clock);
    pos.style.setProperty("--played", (100 * t.clock) / (t.max || 1) + "%");
    const position =
      fmt(t.clock) + (t.clock === 1 ? " pas joué" : " pas joués");
    $("sl-step").textContent = position;
    pos.setAttribute("aria-valuetext", position + " sur " + fmt(t.max));
    $("sl-known").textContent =
      fmt(t.max) +
      (t.mode === "replay"
        ? " au total"
        : t.max === 1
          ? " calculé"
          : " calculés");
    $("sl-clock").textContent = t.limited
      ? "Plafond · 1 500 pas"
      : "Fin naturelle";
    this.onTimeline?.(t, this.reading);
    const len = this.ticks.length;
    $("sl-rate").textContent =
      len > 1
        ? fmt((1000 * (len - 1)) / (this.ticks[len - 1] - this.ticks[0]), 1) +
          " pas/s mesurés"
        : "— pas/s mesurés";
  }
  pause() {
    this.token++;
    this.game.cancel();
    this.reading = this.waiting = false;
    clearTimeout(this.timer);
    cancelAnimationFrame(this.animation);
    this.controls();
  }
  private seek(n?: number) {
    const t = this.game;
    if (
      t.error ||
      n === undefined ||
      n < 0 ||
      !t.frames.length ||
      n > t.max + Number(t.mode !== "replay") ||
      (n > t.clock && (t.capped || t.terminal))
    )
      return;
    this.pause();
    this.request(n);
    slider().value = String(n);
  }
  private toggle() {
    const t = this.game;
    if (this.reading) {
      this.pause();
      return;
    }
    if (!t.frames.length || this.waiting || t.error) return;
    if (t.terminal) {
      this.reset();
      return;
    }
    this.reading = true;
    this.ticks = [];
    this.due = performance.now();
    this.controls();
    if (t.capped) {
      t.limited = false;
      syncSelect(t);
      this.request(t.clock);
    } else this.schedule();
  }
  private schedule() {
    clearTimeout(this.timer);
    const now = performance.now();
    this.due = Math.max(now, this.due + 1000 / this.game.speed);
    this.timer = window.setTimeout(
      () => this.request(this.game.clock + 1),
      Math.max(0, this.due - now - 1000 / 60),
    );
  }
}
