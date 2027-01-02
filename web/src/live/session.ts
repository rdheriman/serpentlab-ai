import { levels, start, type Level, type State } from "../engine.ts";
import { Grid, visible, natural } from "./grid.ts";
import { empty, result, type Choice, type Memory } from "./memory.ts";
import { survival } from "./survival.ts";
import { deadline } from "./deadline.ts";
import { evaluate } from "./lookahead.ts";
import type { Agent, Mode, Predictor } from "./model.ts";

export interface Settings {
  agent: Agent;
  level: Level;
  seed: number;
}
interface Point {
  state: State;
  memory: Memory;
}
export interface Decision extends Omit<Choice, "next"> {
  q: number[] | null;
  compute: number;
  search: number;
}
interface Pending {
  decision: Decision;
  next: Memory;
  obs: Float32Array | null;
}
export function select(
  policy: Mode,
  g: Grid,
  n: ReturnType<Grid["node"]>,
  q: number[] | null,
  raw: number | null,
  m: Memory,
) {
  if (policy === "A6") return evaluate(g, n, null, null, m).d;
  if (!q || raw === null) throw Error("Réseau manquant");
  switch (policy) {
    case "A0":
      return result(raw, m);
    case "Q07":
      return survival(g, n, q, raw, m);
    case "D0":
      return deadline(g, n, q, raw, m);
    default:
      throw Error("Politique inconnue");
  }
}
export class Session {
  private points = new Map<number, Point>();
  private furthest = 0;
  private pending?: Promise<Pending>;
  private network: Predictor;
  private grid: Grid;
  private current: Point;
  get state() {
    return this.current.state;
  }
  get memory() {
    return this.current.memory;
  }
  constructor(settings: Settings, network: Predictor) {
    const { level, seed } = settings;
    if (
      !levels.includes(level) ||
      !Number.isInteger(seed) ||
      seed < 40000 ||
      seed > 40049
    )
      throw Error("Graine de développement requise");
    this.network = network;
    const state = start(level, seed);
    this.grid = new Grid(visible(state));
    this.current = { state, memory: empty() };
    this.points.set(0, this.current);
  }
  private async calculate({ state, memory }: Point): Promise<Pending> {
    if (state.end_reason) throw Error("Partie terminée");
    const begin = performance.now();
    const board = visible(state);
    const { obs, raw, q } = await this.network.run(this.grid, board);
    const planned = performance.now();
    const { next, ...choice } = select(
      this.network.policy,
      this.grid,
      this.grid.node(board),
      q,
      raw,
      memory,
    );
    const end = performance.now();
    return {
      decision: { ...choice, q, compute: end - begin, search: end - planned },
      next,
      obs,
    };
  }
  inspect() {
    this.pending ??= this.calculate(this.current);
    return this.pending;
  }
  async advance() {
    const before = this.current;
    const pending = await this.inspect();
    if (before !== this.current) throw Error("Transition périmée");
    const state = natural(before.state, pending.decision.turn);
    this.current = { state, memory: pending.next };
    this.pending = undefined;
    this.furthest = Math.max(this.furthest, state.steps);
    if (state.steps % 32 === 0) this.points.set(state.steps, this.current);
  }
  // A cancelled rewind can leave the worker behind the visible frame.
  // Only previously visited steps are restorable.
  async restore(target: number) {
    if (!Number.isInteger(target) || target < 0 || target > this.furthest)
      throw Error("Retour invalide");
    this.current = this.points.get(target - (target % 32))!;
    this.pending = undefined;
    while (this.state.steps < target) await this.advance();
  }
}
