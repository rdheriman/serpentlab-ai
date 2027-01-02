import { $, icon, fmt, reasons } from "../ui.ts";
import { option } from "../studio/catalog.ts";
import {
  movie,
  moment,
  Director,
  story,
  type Film,
  type Shot,
} from "./source.ts";
import { Queue, select } from "./queue.ts";
import { heading, paint, result, template } from "./script.ts";

const input = (id: string) => $<HTMLInputElement>("ev-" + id);
const dialog = (id: string) => $<HTMLDialogElement>("ev-" + id);
const time = (s: number) =>
  Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");

export class Player {
  private box = document.createElement("dialog");
  private list = story.chapters;
  private index = 0;
  private elapsed = 0;
  private cycle = 0;
  private director = new Director();
  private queue: Queue;
  private film?: Film;
  private last = 0;
  private token = 0;
  private busy = false;
  private reading = false;
  private inspecting = false;
  private step = 0;
  private lastCaption = "";
  private frames: Shot[] = [];
  private due = 0;
  private ticks: number[] = [];
  private complete = false;
  private get c() {
    return this.list[this.index];
  }
  private get full() {
    return !this.list[0].duration;
  }
  private get live() {
    return this.full && !this.c.clip;
  }
  private get offset() {
    return this.list.slice(0, this.index).reduce((n, c) => n + c.duration, 0);
  }
  private get duration() {
    return this.list.reduce((n, c) => n + c.duration, 0);
  }
  private get clock() {
    return this.c.duration
      ? ((this.elapsed - this.offset) / this.c.duration) *
          story.chapters.find((c) => c.id === this.c.id)!.duration
      : 0;
  }
  private get position() {
    return moment(this.c, this.clock);
  }
  constructor(pause: () => void, go: (human: boolean) => void) {
    const box = this.box;
    box.id = "evolution";
    box.setAttribute("aria-label", "Évolution de l’intelligence artificielle");
    box.innerHTML = template;
    document.body.append(box);
    result();
    this.queue = new Queue();
    box.addEventListener("change", (e) => {
      if ((e.target as Element).closest("#ev-options"))
        $("ev-loaded").textContent = "";
    });
    select("rate").value = "20";
    select("speed").value = "1";
    // The native close event runs later, possibly after another deep link.
    const close = () => {
      dialog("issue").close();
      dialog("settings").close();
      box.close();
      this.stop();
      this.invalidate();
      if (/^#(evolution|integrale)/.test(location.hash))
        history.replaceState(null, "", location.pathname);
      if (document.fullscreenElement === document.documentElement && this.wide)
        void document.exitFullscreen();
      this.wide = false;
    };
    box.oncancel = (event) => {
      event.preventDefault();
      close();
    };
    $("ev-close").onclick = close;
    $("ev-exit").onclick = close;
    $("ev-direct").onclick = () => {
      close();
      go(false);
    };
    $("ev-human").onclick = () => {
      close();
      go(true);
    };
    $("ev-again").onclick = () => this.start(0, true);
    $("ev-skip").onclick = () => {
      dialog("issue").close();
      this.advance();
    };
    $("ev-retry").onclick = () => {
      dialog("issue").close();
      this.load(this.index, true, this.elapsed);
    };
    $("ev-wide").onclick = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch {
        $("ev-info").textContent = "Plein écran indisponible · lecteur étendu";
      }
    };
    $("ev-wide").addEventListener(
      "click",
      () => (this.wide = !document.fullscreenElement),
    );
    $("ev-menu").onclick = () => this.settings(this.full);
    $("ev-back").onclick = () => {
      dialog("settings").close();
      select("format").value = this.full
        ? "full"
        : this.duration === 60
          ? "short"
          : "standard";
    };
    dialog("settings").oncancel = () =>
      (select("format").value = this.full
        ? "full"
        : this.duration === 60
          ? "short"
          : "standard");
    select("list").onchange = () =>
      this.load(select("list").selectedIndex, false);
    select("format").onchange = () => {
      const f = select("format").value;
      if (f === "full") return this.settings(true);
      this.start(0, true, f);
    };
    $("ev-load").onclick = () => void this.preload();
    $("ev-start").onclick = () => {
      dialog("settings").close();
      this.start(0, true, "full");
    };
    $("ev-play").onclick = () => this.toggle();
    $("ev-prev").onclick = () => this.walk(-1);
    $("ev-next").onclick = () => this.walk(1);
    $("ev-see").onclick = () => {
      this.stop();
      this.inspecting = !this.inspecting;
      this.frame(
        this.inspecting || this.full ? this.step : this.position.count,
      );
    };
    input("seek").oninput = () => {
      const n = input("seek").valueAsNumber;
      this.stop();
      if (this.full) {
        this.complete = false;
        this.frame(n);
        return;
      }
      let at = 0;
      const i = this.list.findIndex((c) => (at += c.duration) > n);
      this.load(i < 0 ? this.list.length - 1 : i, false, n);
    };
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.stop();
    });
    window.addEventListener("blur", () => this.stop());
    document.addEventListener("freeze", () => this.stop());
    window.addEventListener("pagehide", () => this.stop());
    matchMedia("(orientation: portrait)").addEventListener("change", () =>
      this.stop(),
    );
    new ResizeObserver(() => {
      if (box.open && this.frames.length) this.display();
    }).observe($("ev-board"));
    box.addEventListener("keydown", (e) => {
      if (
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLInputElement ||
        dialog("settings").open ||
        dialog("issue").open
      )
        return;
      if (e.code === "Space" && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        this.toggle();
      }
      if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
        e.preventDefault();
        this.walk(e.code === "ArrowLeft" ? -1 : 1);
      }
    });
    document.querySelector("#ev-text div")!.innerHTML = story.chapters
      .map(
        (c) =>
          `<h3>${c.title}</h3><p>${c.intro}</p>${c.stops.map(([, step, text]) => `<div>${step} · ${text}</div>`).join("")}`,
      )
      .join("");
    const open = (key = "") => {
      pause();
      if (!box.open) box.showModal();
      this.open(key);
    };
    for (const id of ["ev-launch", "ev-study"]) $(id).onclick = () => open();
    const link = () => {
      const [hash, key] = location.hash.split("/");
      if (hash === "#evolution") open(key);
      else if (hash === "#integrale")
        open(key === "direct" ? "live" : "archive");
      else if (box.open) close();
    };
    addEventListener("hashchange", link);
    link();
  }
  private wide = false;
  private settings(full: boolean) {
    this.stop();
    $("ev-options").hidden = !full;
    $("ev-loaded").textContent = "";
    dialog("settings").showModal();
  }
  private async preload() {
    const list = $("ev-options").hidden ? this.list : this.queue.chapters();
    const button = $<HTMLButtonElement>("ev-load");
    button.disabled = true;
    const misses = [];
    const token = this.token;
    for (const c of list) {
      if (token !== this.token || !dialog("settings").open) break;
      $("ev-loaded").textContent = "Préparation · " + c.title;
      try {
        if (c.clip === "result") continue;
        if (c.clip) await movie(c.clip);
        else await this.warmer.live(c.actors[0], c.level, c.seed).at(0);
      } catch {
        misses.push(c.title);
      }
    }
    this.warmed = !misses.length && list.every((c) => !c.clip);
    $("ev-loaded").textContent = misses.length
      ? "Indisponible · " + misses.join(", ")
      : "Parcours prêt · " + list.length + " étapes";
    button.disabled = false;
  }
  private warmer = new Director();
  private warmed = false;
  private open(key: string) {
    const full = ["live", "archive"].includes(key);
    if (full) {
      select("source").value = key;
      select("source").dispatchEvent(new Event("change"));
      this.start(0, false, "full");
      this.settings(true);
      return;
    }
    const i = story.chapters.findIndex((c) => c.id === key);
    this.start(
      Math.max(0, i),
      !key || key === "short",
      key === "short" ? "short" : "standard",
      key === "961" ? 120 : undefined,
    );
  }
  private start(
    i: number,
    play: boolean,
    format = select("format").value,
    at?: number,
  ) {
    if (format === "full" && this.queue.live && this.warmed) {
      [this.director, this.warmer] = [this.warmer, this.director];
      this.warmed = false;
    }
    this.cycle = 1;
    select("format").value = format;
    this.list =
      format === "full"
        ? this.queue.chapters()
        : format === "short"
          ? story.chapters
              .filter((c) => story.short[c.id])
              .map((c) => ({ ...c, duration: story.short[c.id] }))
          : story.chapters;
    select("list").innerHTML = this.list
      .map((c, i) =>
        option(i, i + 1 + " / " + this.list.length + " · " + c.title),
      )
      .join("");
    select("rate").hidden = !this.full;
    select("speed").hidden = this.full;
    $("ev-fps").hidden = !this.full;
    if (at !== undefined) i = this.list.findIndex((c) => c.id === "detour");
    this.load(i, play, at);
  }
  private invalidate() {
    this.token++;
    this.director.cancel();
    this.busy = false;
  }
  private load(i: number, play: boolean, at?: number) {
    this.invalidate();
    this.complete = false;
    this.index = i;
    this.elapsed = at ?? this.offset;
    this.reading = play && !document.hidden;
    this.inspecting = false;
    this.last = this.due = 0;
    this.frames = [];
    this.film = undefined;
    delete this.box.dataset.step;
    document.querySelector(".ev-copy")!.scrollTop = 0;
    this.step = 0;
    this.ticks = [];
    this.lastCaption = "";
    $("ev-fps").textContent = "";
    select("list").selectedIndex = i;
    const end = this.c.clip === "result";
    $("ev-main").hidden = end;
    $("ev-end").hidden = !end;
    $("ev-info").textContent = "";
    this.box.dataset.chapter = this.c.id;
    this.box.dataset.pair = String(!end && this.c.actors.length === 2);
    this.box.dataset.cycle = String(this.cycle);
    this.box.scrollTop = 0;
    this.box.dataset.status = "loading";
    if (end) {
      this.controls();
      this.schedule();
      return;
    }
    heading(this.c, this.live);
    $("ev-caption").textContent = "Préparation…";
    $("ev-detail").textContent = "";
    $("ev-board").style.visibility = "hidden";
    const token = this.token;
    void Promise.resolve()
      .then(() =>
        this.live
          ? this.director.live(this.c.actors[0], this.c.level, this.c.seed)
          : movie(this.c.clip),
      )
      .then((f) => {
        if (token !== this.token) return;
        this.film = f;
        this.frame(this.full ? 0 : this.position.count);
        const next = this.list[i + 1]?.clip;
        if (next && next !== "result") void movie(next).catch(() => {});
      })
      .catch(() => this.fail(token));
  }
  private fail(token: number) {
    if (token !== this.token) return;
    this.stop();
    this.busy = false;
    $("ev-message").textContent =
      this.c.title + " · ressource locale absente ou altérée.";
    if (!dialog("issue").open) dialog("issue").showModal();
  }
  private walk(delta: number) {
    this.stop();
    if (!this.film) return;
    this.inspecting = true;
    this.frame(
      Math.max(
        0,
        Math.min(
          this.step + delta,
          this.film.length + Number(this.live && !this.terminal),
        ),
      ),
    );
  }
  private get terminal() {
    return (
      this.frames.length > 0 && this.frames.every((f) => !!f.state.end_reason)
    );
  }
  private frame(n: number) {
    if (!this.film) return;
    const token = ++this.token;
    this.busy = true;
    void this.film
      .at(n)
      .then((frames) => {
        if (token !== this.token) return;
        this.busy = false;
        this.frames = frames;
        this.step = n;
        this.box.dataset.step = String(n);
        $("ev-board").style.visibility = "";
        this.display();
        this.controls();
        this.schedule();
      })
      .catch(() => this.fail(token));
  }
  private display() {
    const s = this.frames.at(-1)!.state;
    const position = this.full ? null : this.position;
    const caption = this.inspecting
      ? "Examen du coup"
      : this.full
        ? s.end_reason
          ? reasons[s.end_reason]
          : "Partie " + (this.index + 1) + " sur " + this.list.length
        : position!.caption;
    this.box.dataset.exam = String(this.inspecting);
    this.lastCaption = caption;
    paint(
      this.frames,
      caption,
      this.inspecting,
      !!position && this.c.id === "detour" && position.i === 1,
    );
  }
  private controls() {
    const slider = input("seek"),
      play = $("ev-play");
    this.box.dataset.status = this.complete
      ? "done"
      : this.reading
        ? "playing"
        : "paused";
    const summary = this.c.clip === "result";
    for (const id of ["see", "prev", "next"])
      $<HTMLButtonElement>("ev-" + id).disabled = summary;
    $<HTMLButtonElement>("ev-prev").disabled = summary || this.step === 0;
    $<HTMLButtonElement>("ev-next").disabled = summary || this.terminal;
    $("ev-see").textContent = this.inspecting
      ? "Retour au récit"
      : "Examiner ce coup";
    if (play.dataset.playing !== String(this.reading)) {
      play.dataset.playing = String(this.reading);
      play.innerHTML = icon(this.reading ? "Pause" : "Play");
    }
    play.setAttribute("aria-label", this.reading ? "Pause" : "Lecture");
    play.title = this.reading ? "Pause" : "Lecture";
    slider.step = this.full ? "1" : "0.01";
    slider.max = String(this.full ? (this.film?.length ?? 0) : this.duration);
    $("ev-total").textContent = this.full
      ? this.live
        ? "Direct"
        : fmt(this.film?.length ?? 0)
      : time(this.duration);
    this.progress();
  }
  private progress() {
    input("seek").value = String(this.full ? this.step : this.elapsed);
    $("ev-time").textContent = this.full ? fmt(this.step) : time(this.elapsed);
  }
  private tick = () => {
    if (!this.reading || this.busy || !this.box.open) return;
    const now = performance.now();
    if (!this.last) {
      this.last = now;
      this.due = now + 1000 / Number(select("rate").value);
    }
    if (this.full) {
      if (now < this.due) return this.schedule();
      if (this.terminal) {
        this.advance();
        return;
      }
      const period = 1000 / Number(select("rate").value);
      this.due = Math.max(now, this.due + period);
      this.ticks = this.ticks.filter((t) => now - t < 1000);
      this.ticks.push(now);
      $("ev-fps").textContent = this.ticks.length + " pas/s";
      this.frame(this.step + 1);
    } else {
      this.elapsed = Math.min(
        this.duration,
        this.elapsed +
          ((now - this.last) * Number(select("speed").value)) / 1000,
      );
      this.last = now;
      if (this.elapsed >= this.offset + this.c.duration) {
        this.advance();
        return;
      }
      this.progress();
      if (this.film) {
        const next = this.position;
        const n = next.caption.includes("→")
          ? next.count
          : Math.min(this.step + 1, next.count);
        if (n !== this.step) {
          this.frame(n);
          return;
        }
        if (this.lastCaption !== this.position.caption) this.display();
      }
      this.schedule();
    }
  };
  private animation = 0;
  private schedule() {
    cancelAnimationFrame(this.animation);
    if (this.reading) this.animation = requestAnimationFrame(this.tick);
  }
  private advance() {
    if (this.index + 1 < this.list.length) this.load(this.index + 1, true);
    else if (input("loop").checked) {
      this.cycle++;
      this.load(0, true);
    } else {
      this.complete = true;
      this.stop();
      this.controls();
    }
  }
  private stop() {
    this.reading = false;
    cancelAnimationFrame(this.animation);
    if (this.box.open) this.controls();
  }
  private toggle() {
    if (this.reading) return this.stop();
    if (this.complete) return this.start(0, true);
    this.reading = true;
    this.last = 0;
    this.inspecting = false;
    this.controls();
    if (!this.full && this.film) this.frame(this.position.count);
    else {
      if (this.frames.length) this.display();
      this.schedule();
    }
  }
}
