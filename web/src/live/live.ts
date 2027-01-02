import "./live.css";
import { $, fmt, icon } from "../ui.ts";
import type { Level } from "../engine.ts";
import type { Replay } from "../replay.ts";
import { Channel, type Frame, type Reply } from "./channel.ts";
import type { Agent } from "./model.ts";
import type { Settings } from "./session.ts";
import { layout, names, paint, present } from "./view.ts";

declare const LIVE_VERIFIED: string[];
const btn = (name: string) => $<HTMLButtonElement>("lv-" + name);
const pick = (name: string) => $<HTMLSelectElement>("lv-" + name);

export class Live {
  private preferred = true;
  private replay?: Replay;
  private game = 0;
  private target = 0;
  private channel: Channel;
  private settings!: Settings;
  private frame?: Frame;
  private timer = 0;
  private animation = 0;
  private running = false;
  private waiting = false;
  private ticks: number[] = [];
  private due = 0;
  private failed = false;
  private get active() {
    return !$("lv").hidden;
  }
  private get limited() {
    return pick("limit").value === "limited";
  }
  private get speed() {
    return Number(pick("speed").value);
  }
  constructor(refresh: () => void) {
    document.querySelector("main")!.insertAdjacentHTML("afterbegin", layout);
    this.channel = new Channel(
      (reply, elapsed) => this.receive(reply, elapsed),
      () => this.fail(),
    );
    btn("replay").onclick = async () => {
      this.pause();
      if (!this.replay) {
        const module = await import("../replay.ts").catch(() => null);
        if (!this.active || this.replay) return;
        if (!module) {
          $("lv-error").textContent =
            "Relecture indisponible. Rétablissez la connexion au serveur local puis rechargez la page.";
          return;
        }
        this.replay = new module.Replay(refresh);
      } else $("rp-open").click();
      this.preferred = false;
      refresh();
    };
    btn("v1").onclick = () => {
      this.suspend();
      this.preferred = false;
      if (this.replay) $("rp-live").click();
      refresh();
    };
    btn("return").onclick = () => {
      this.preferred = true;
      refresh();
    };
    for (const name of ["agent", "level", "seed"])
      pick(name).onchange = () => this.reset();
    pick("limit").onchange = () => {
      this.suspend();
      this.request(
        Math.min(this.frame?.state.steps ?? 0, this.limited ? 1500 : Infinity),
      );
    };
    pick("speed").onchange = () => {
      this.ticks = [];
      this.due = performance.now();
      this.rate();
      if (this.running && !this.waiting) {
        clearTimeout(this.timer);
        this.schedule();
      }
    };
    btn("play").onclick = () => this.toggle();
    btn("reset").onclick = () => this.reset();
    btn("back").onclick = () => this.move(-1);
    btn("next").onclick = () => this.move(1);
    new ResizeObserver(() => {
      if (this.active && this.frame) paint(this.frame);
    }).observe($("lv-board"));
    const pause = () => {
      if (this.running) this.suspend();
    };
    for (const e of ["blur", "pagehide"]) window.addEventListener(e, pause);
    document.addEventListener("visibilitychange", pause);
    matchMedia("(orientation: portrait)").addEventListener("change", pause);
    document.addEventListener(
      "keydown",
      (e) => {
        if (
          !this.active ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          document.querySelector("dialog[open]") ||
          e.target instanceof HTMLSelectElement ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLButtonElement
        )
          return;
        if (
          e.code === "Space" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight"
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            if (e.code === "Space") this.toggle();
            else this.move(e.key === "ArrowRight" ? 1 : -1);
          }
        }
      },
      true,
    );
  }
  sync(watch: boolean) {
    const active = watch && this.preferred;
    const recorded = this.replay?.sync(watch && !active) ?? false;
    const changed = active !== this.active;
    document.body.dataset.direct = String(active);
    $("lv").hidden = !active;
    const entry = btn("return");
    entry.hidden = !watch || active;
    if (recorded && !entry.closest(".rp-heading")) $("rp-live").after(entry);
    else if (!recorded && entry.closest(".rp-heading")) $("lv").before(entry);
    document.querySelector<HTMLElement>(".headline")!.hidden =
      recorded || active;
    $<HTMLInputElement>("seed").disabled = recorded || active;
    if (active) $<HTMLButtonElement>("verify").disabled = true;
    if (changed) {
      if (!active) this.suspend();
      else if (!this.frame) this.reset();
      else this.show();
    }
    return active || recorded;
  }
  private reset() {
    this.suspend();
    this.settings = {
      agent: pick("agent").value as Agent,
      level: pick("level").value as Level,
      seed: Number(pick("seed").value),
    };
    this.game++;
    this.frame = undefined;
    this.failed = false;
    this.ticks = [];
    $("lv-error").textContent = "";
    $("lv-info").textContent =
      "Chargement de " + names[this.settings.agent] + "…";
    $("lv-badge").textContent = "";
    $("lv-id").textContent = this.settings.agent + " · grille 15 × 15";
    for (const id of ["lv-score", "lv-step", "lv-since", "lv-label", "lv-rate"])
      $(id).textContent = "—";
    $("lv-end").hidden = true;
    $("lv-board").style.visibility = "hidden";
    this.request(0);
  }
  private request(step: number) {
    this.target = step;
    this.waiting = true;
    this.channel.send({
      game: this.game,
      step,
      settings: this.settings,
      limited: this.limited,
    });
    this.controls();
  }
  private fail() {
    this.suspend();
    this.failed = true;
    this.frame = undefined;
    $("lv-badge").textContent = "";
    $("lv-info").textContent = "";
    $("lv-error").textContent =
      names[this.settings.agent] +
      " indisponible. Vérifiez les ressources locales ou choisissez un autre agent.";
    this.controls();
  }
  private receive(reply: Reply, elapsed: number) {
    if (!this.active || reply.game !== this.game || reply.step !== this.target)
      return;
    if (!reply.frame || reply.frame.state.steps !== reply.step) {
      this.fail();
      return;
    }
    const frame = reply.frame;
    // Commit to the screen once per paint. A late response slows the clock.
    this.animation = requestAnimationFrame(() => {
      const advanced = this.frame && frame.state.steps > this.frame.state.steps;
      this.frame = frame;
      this.waiting = false;
      const now = performance.now();
      if (this.running && advanced) {
        this.ticks.push(now);
        if (this.ticks.length > this.speed + 1) this.ticks.shift();
      }
      const el = $("lv");
      el.dataset.worker = String(reply.workerMs);
      el.dataset.roundtrip = String(elapsed);
      if (!frame.decision) this.running = false;
      this.show();
      if (this.running) this.schedule();
    });
  }
  private show() {
    if (!this.frame) return;
    $("lv-board").style.visibility = "visible";
    $("lv-badge").textContent = LIVE_VERIFIED.includes(this.settings.agent)
      ? "Direct vérifié"
      : "Direct local";
    present(this.frame, this.settings);
    paint(this.frame);
    this.rate();
    this.controls();
  }
  private rate() {
    const n = this.ticks.length;
    $("lv-rate").textContent =
      n >= 2
        ? fmt(((n - 1) * 1000) / (this.ticks[n - 1] - this.ticks[0]), 1) +
          " pas/s mesurés"
        : "— pas/s mesurés";
  }
  private controls() {
    const s = this.frame?.state;
    const status = $("lv-status");
    status.textContent = this.failed
      ? "Indisponible"
      : !s
        ? "Chargement"
        : this.running
          ? "En cours"
          : this.frame?.capped
            ? "Plafond"
            : s.end_reason
              ? "Terminée"
              : "En pause";
    status.classList.toggle("live", this.running);
    const play = btn("play");
    play.innerHTML = this.running
      ? icon("Pause") + " Pause"
      : s?.end_reason
        ? icon("RotateCcw") + " Rejouer"
        : icon("Play") +
          (this.frame?.capped
            ? " Continuer"
            : s?.steps
              ? " Reprendre"
              : " Lancer");
    play.disabled = !s || (!this.running && this.waiting);
    btn("back").disabled = this.waiting || this.running || !s?.steps;
    btn("next").disabled =
      this.waiting || this.running || !this.frame?.decision;
  }
  private move(delta: number) {
    if (this.running || this.waiting || !this.frame) return;
    const n = this.frame.state.steps;
    if (delta < 0 ? n > 0 : !!this.frame.decision) this.request(n + delta);
  }
  private toggle() {
    if (this.running) {
      this.suspend();
      return;
    }
    if (!this.frame || this.waiting) return;
    if (this.frame.state.end_reason) {
      this.reset();
      return;
    }
    this.running = true;
    this.ticks = [];
    this.due = performance.now();
    this.controls();
    if (this.frame.capped) {
      pick("limit").value = "natural";
      this.request(1500);
    } else this.schedule();
  }
  private schedule() {
    const now = performance.now(),
      period = 1000 / this.speed;
    this.due = Math.max(now, this.due + period);
    this.timer = window.setTimeout(
      () => {
        if (this.running && this.frame)
          this.request(this.frame.state.steps + 1);
      },
      Math.max(0, this.due - now - 1000 / 60),
    );
  }
  pause() {
    // The info dialog can open before the first frame has loaded.
    if (this.frame || !this.active) this.suspend();
  }
  private suspend() {
    this.running = false;
    clearTimeout(this.timer);
    cancelAnimationFrame(this.animation);
    this.channel.cancel();
    this.waiting = false;
    this.replay?.pause();
    this.controls();
  }
}
