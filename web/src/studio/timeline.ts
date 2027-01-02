import { Channel, type Reply, type Frame } from "../live/channel.ts";
import type { Decision } from "../live/session.ts";
import type { Pair, Track } from "../replay-data.ts";
import { load, pair, stateAt, atLimit } from "../replay-data.ts";
import { type Setup, type Scene, type Mode, defaults } from "./catalog.ts";

type Inspection = Pick<
  Decision,
  "raw" | "turn" | "q" | "plan" | "trigger" | "cause" | "reason" | "invalid"
> &
  Partial<Decision>;
export type Display = Omit<Frame, "decision"> & { decision: Inspection | null };
export interface Sample {
  frames: Display[];
  worker: number[];
  start: number;
  received: number;
}
export function finished(f: Display) {
  return !!f.state.end_reason || f.capped;
}
export function modified(f: Display) {
  const d = f.decision;
  return !!d && d.raw !== null && d.raw !== d.turn;
}

// Every lane owns its worker. Only the latest ticket can resolve the pending request.
type Result = Pick<Reply, "snapshot"> & { frame: Frame; ms: number };
class Lane {
  private done?: (value: Result) => void;
  private fail?: (err: Error) => void;
  private channel = new Channel(
    (r) => {
      if (!r.frame || r.step !== r.frame.state.steps)
        this.fail?.(Error("Ressource absente ou altérée"));
      else
        this.done?.({ frame: r.frame, ms: r.workerMs, snapshot: r.snapshot });
    },
    () => this.fail?.(Error("Calcul local indisponible")),
  );
  cancel() {
    this.channel.cancel();
    this.fail?.(Error("Annulé"));
    this.done = undefined;
    this.fail = undefined;
  }
  get(
    game: number,
    setup: Setup,
    i: number,
    step: number,
    limited: boolean,
    inspect = false,
  ) {
    this.cancel();
    return new Promise<Result>((resolve, reject) => {
      this.done = resolve;
      this.fail = reject;
      this.channel.send({
        game,
        step,
        limited,
        inspect,
        settings: {
          agent: setup.players[i],
          level: setup.level,
          seed: setup.seed,
        },
      });
    });
  }
}
const archives = new Map<string, Awaited<ReturnType<typeof load>>>();
function recorded(t: Track, step: number, limited: boolean): Display {
  const state = stateAt(t, step),
    capped = atLimit(state, limited),
    d = capped ? null : t.decisions[state.steps];
  return {
    state,
    capped,
    interventions: t.edits.filter((n) => n < state.steps).length,
    decision: d
      ? {
          raw: d.raw,
          turn: d.action,
          reason: d.reason,
          cause: d.reason,
          q: d.q,
          plan: d.plan,
          trigger: d.trigger,
          invalid: d.invalidated,
        }
      : null,
  };
}
export class Timeline {
  readonly mode: Mode;
  setup: Setup;
  scene: Scene = "detour";
  private lanes: Lane[] = [];
  private generation = 0;
  private archive?: Pair;
  private ticket = 0;
  frames: Display[] = [];
  clock = 0;
  known = 0;
  first = 0;
  ends: number[] = [];
  limited = false;
  speed = 10;
  side = 0;
  path = true;
  edits = new Set<number>();
  apples = new Set<number>();
  error = "";
  constructor(mode: Mode) {
    this.mode = mode;
    this.setup = defaults(mode !== "solo");
  }
  get max() {
    return Math.min(this.known, this.limited ? 1500 : Infinity);
  }
  get capped() {
    return this.frames.some((f) => f.capped);
  }
  get terminal() {
    return (
      this.frames.length > 0 && this.frames.every((f) => !!f.state.end_reason)
    );
  }
  get destructive() {
    return this.mode !== "replay" && this.known > 0 && !this.terminal;
  }

  get common() {
    return this.frames.length === 2 && (!this.first || this.clock < this.first);
  }
  cancel() {
    this.ticket++;
    this.lanes.forEach((l) => l.cancel());
  }
  reset(setup: Setup) {
    this.cancel();
    this.generation++;
    this.setup = setup;
    this.side = this.mode === "replay" ? 1 : 0;
    this.frames = [];
    this.first = this.clock = this.known = 0;
    this.error = "";
    this.apples.clear();
    this.edits.clear();
    this.ends = [];
    this.archive = undefined;
  }
  async open(scene: Scene) {
    this.reset(defaults(true));
    this.scene = scene;
    const t = this.ticket,
      key = scene === "witness" ? "detour" : scene;
    const data = archives.get(key) ?? (await load(key));
    archives.set(key, data);
    if (this.ticket !== t) return false;
    const a = (this.archive = pair(data, scene === "witness"));
    this.first = a.first;
    this.known = a.total;
    this.edits = new Set(a.right.edits);
    this.apples = new Set(a.collects);
    this.ends = [a.left.steps, a.right.steps];
    this.setup = {
      players: [a.left.agent, a.right.agent],
      level: a.level,
      seed: a.seed,
    };
    return true;
  }
  async snapshot() {
    const side = this.side,
      visible = this.frames[side];
    if (this.mode === "replay" || !visible?.decision)
      throw Error("Pas indisponible");
    const { frame, snapshot } = await this.lanes[side].get(
      this.generation,
      this.setup,
      side,
      visible.state.steps,
      this.limited,
      true,
    );
    if (
      !snapshot ||
      !frame.decision ||
      frame.decision.turn !== visible.decision.turn ||
      JSON.stringify(frame.state) !== JSON.stringify(visible.state)
    )
      throw Error("Position périmée");
    return { ...snapshot, state: frame.state, decision: frame.decision };
  }
  async read(step: number): Promise<Sample> {
    const start = performance.now();
    if (
      step < 0 ||
      step > this.max + Number(this.mode !== "replay") ||
      (this.limited && step > 1500)
    )
      throw Error("Position indisponible");
    if (this.mode === "replay") {
      if (!this.archive) throw Error("Relecture indisponible");
      const frames = [this.archive.left, this.archive.right].map((t) =>
        recorded(t, step, this.limited),
      );
      return { start, frames, worker: [], received: performance.now() };
    }
    const results = await Promise.all(
      this.setup.players.map((agent, i) => {
        const lane = (this.lanes[i] ??= new Lane());
        return lane
          .get(
            this.generation,
            this.setup,
            i,
            Math.min(step, this.ends[i] ?? Infinity),
            this.limited,
          )
          .catch(() => {
            throw Error(
              agent +
                " indisponible. Vérifiez le modèle local ou choisissez un autre agent.",
            );
          });
      }),
    );
    return {
      start,
      frames: results.map((r) => r.frame),
      worker: results.map((r) => r.ms),
      received: performance.now(),
    };
  }
  // Called only at the paint barrier, after every active player has answered.
  commit(step: number, frames: Display[]) {
    if (this.mode !== "replay") {
      if (
        step === this.known + 1 &&
        this.clock === this.known &&
        frames.some((f, i) => f.state.score > this.frames[i].state.score)
      )
        this.apples.add(step);
      this.known = Math.max(step, this.known);
      for (const [i, f] of frames.entries()) {
        if (f.state.end_reason) this.ends[i] = f.state.steps;
        if (modified(f)) this.edits.add(step);
      }
      const [a, b] = frames;
      if (
        !this.first &&
        a.decision &&
        b?.decision &&
        a.decision.turn !== b.decision.turn
      )
        this.first = step + 1;
    }
    this.clock = step;
    this.frames = frames;
  }
  event(items: Set<number>) {
    const points = Array.from(items).filter((n) => n <= this.max);
    return (
      points.find((n) => n > this.clock) ?? points.find((n) => n !== this.clock)
    );
  }
}
