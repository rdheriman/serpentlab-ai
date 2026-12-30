import { encode, start, step, type State, type Level } from "./engine.ts";
import type { Model, Scene, Example, Frame } from "./data.ts";
import { predict, type Prediction } from "./inference.ts";
export type View = "watch" | "human" | "compare" | "learning";
export type Engine = typeof predict;

export class Match {
  state: State;
  previous: State[] = [];
  pending: number | null = null;
  seed: number;
  level: Level;
  speed = 5;
  scene: Scene | null = null;
  constructor(level: Level, seed: number) {
    this.seed = seed;
    this.level = level;
    this.state = start(level, seed);
  }
  queue(direction: number) {
    const turn = (direction - this.state.direction + 4) % 4;
    if (this.pending !== null || turn === 2) return;
    this.pending = [0, 2, -1, 1][turn];
  }
  advance(action = this.pending ?? 0) {
    if (this.state.end_reason) return;
    this.pending = null;
    this.previous.push(this.state);
    this.state = step(this.state, action);
  }
  back() {
    this.pending = null;
    this.state = this.previous.pop() ?? this.state;
  }
}

function checkFrame(s: State, frame: Frame, prediction: Prediction) {
  const agrees = (actual: State, expected: Frame["before"]) =>
    Object.entries(expected).every(
      ([k, v]) =>
        JSON.stringify(actual[k as keyof State]) === JSON.stringify(v),
    );
  if (
    s.steps + 1 !== frame.step ||
    !agrees(s, frame.before) ||
    prediction.action !== frame.action ||
    !prediction.q.every(
      (q, i) =>
        Math.abs(q - frame.q_values[i]) <=
        1e-5 * (1 + Math.abs(frame.q_values[i])),
    ) ||
    !agrees(step(s, prediction.action), frame.after)
  )
    throw Error("Exemple incompatible au pas " + frame.step);
}
export async function replay(
  example: Example,
  model: Model,
  active: () => boolean,
  engine: Engine = predict,
) {
  const match = new Match(example.difficulty, example.seed);
  const frames = example.frames ?? [example.terminal!];
  for (let i = 1; i <= frames.at(-1)!.step; i++) {
    if (!active()) return;
    const s = match.state;
    const p = await engine(model, encode(s));
    if (!active()) return;
    const frame =
      frames.find((f) => f.step === i) ??
      (example.last_branch?.step === i ? example.last_branch : null);
    if (frame) checkFrame(s, frame, p);
    match.advance(p.action);
  }
  for (let i = 0; i < frames.length; i++) match.back();
  return match;
}

// Exactly one scheduler. Async work is committed only for the current revision.
export class Lab {
  human = new Match("0x1", 42);
  watch = new Match("8x1", 20000);
  view: View = "watch";
  model?: Model;
  playing = false;
  busy = false;
  error = "";
  prediction?: Prediction;
  revision = 0;
  private timer = 0;
  notify = () => {};
  private engine: Engine;
  constructor(engine: Engine = predict) {
    this.engine = engine;
  }
  get game() {
    return this.view === "human" ? this.human : this.watch;
  }
  cancel() {
    this.revision++;
    clearTimeout(this.timer);
    this.playing = false;
    this.busy = false;
    this.human.pending = null;
  }
  pause() {
    this.cancel();
    this.notify();
  }
  switchTo(view: View) {
    this.cancel();
    this.view = view;
    this.notify();
    if (view === "watch" && !this.prediction) void this.refresh();
  }
  choose(model: Model) {
    this.cancel();
    this.model = model;
    this.watch.scene = null;
    this.prediction = undefined;
    void this.refresh();
  }
  reset(level: Level, seed: number) {
    const fresh = new Match(level, seed);
    fresh.speed = this.game.speed;
    this.cancel();
    if (this.view === "human") this.human = fresh;
    else {
      this.watch = fresh;
      this.prediction = undefined;
    }
    void this.refresh();
  }
  async refresh() {
    const version = ++this.revision;
    this.error = "";
    if (this.view !== "watch" || !this.model || this.watch.state.end_reason) {
      this.busy = false;
      this.notify();
      return;
    }
    this.busy = true;
    if (!this.playing) this.notify();
    try {
      const p = await this.engine(this.model, encode(this.watch.state));
      if (version === this.revision) this.prediction = p;
    } catch {
      if (version === this.revision) {
        this.error = "IA indisponible. Réessayez ou choisissez Jouer.";
        this.playing = false;
      }
    } finally {
      if (version === this.revision) {
        this.busy = false;
        this.notify();
      }
    }
  }
  async example(scene: Scene, data: Example, model: Model) {
    this.cancel();
    this.busy = true;
    this.error = "";
    this.notify();
    const version = this.revision;
    try {
      const fresh = await replay(
        data,
        model,
        () => this.revision === version,
        this.engine,
      );
      if (!fresh || this.revision !== version) return;
      fresh.scene = scene;
      fresh.speed = this.watch.speed;
      this.watch = fresh;
      this.model = model;
      this.prediction = undefined;
      await this.refresh();
    } catch (e) {
      if (version === this.revision) {
        this.busy = false;
        this.error =
          e instanceof Error && e.message.startsWith("Exemple")
            ? e.message
            : "Chargement de l’IA impossible. Le jeu humain reste disponible.";
        this.notify();
      }
    }
  }
  back() {
    if (this.view !== "watch" || !this.watch.previous.length) return;
    this.cancel();
    this.watch.back();
    this.prediction = undefined;
    void this.refresh();
  }
  async next() {
    if (
      this.busy ||
      this.game.state.end_reason ||
      !["human", "watch"].includes(this.view)
    )
      return;
    if (this.view === "watch") {
      if (!this.prediction) {
        await this.refresh();
        return;
      }
      this.watch.advance(this.prediction.action);
      this.prediction = undefined;
    } else this.human.advance();
    if (this.game.state.end_reason) this.playing = false;
    await this.refresh();
  }
  toggle() {
    if (this.playing) {
      this.pause();
      if (this.view === "watch" && !this.prediction) void this.refresh();
      return;
    }
    if (
      this.game.state.end_reason ||
      this.busy ||
      !["human", "watch"].includes(this.view)
    )
      return;
    if (this.view === "watch" && !this.prediction) {
      void this.refresh();
      return;
    }
    this.playing = true;
    this.notify();
    this.schedule();
  }
  private schedule(delay = 0) {
    const version = this.revision;
    this.timer = window.setTimeout(async () => {
      if (!this.playing || version !== this.revision) return;
      const tick = performance.now();
      await this.next();
      if (this.playing && this.revision === version + 1)
        this.schedule(
          Math.max(0, 1000 / this.game.speed - (performance.now() - tick)),
        );
    }, delay);
  }
}
