import type { Level, State } from "../engine.ts";
import type { Decision } from "../live/session.ts";
import type { Memory } from "../live/memory.ts";
import { Grid, observe, visible, type Encoder } from "../live/grid.ts";
export interface Schema {
  width: number;
  height: number;
  channels: string[];
  legend: string;
}
export function matrix(schema: Schema, data: ArrayLike<number>) {
  const { width, height, channels } = schema;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    !channels.length ||
    width * height * channels.length !== data.length ||
    data.length > 32768 ||
    !Array.from(data).every(Number.isFinite)
  )
    throw Error("Dimensions ou valeurs incompatibles");
  return channels.map((name, c) => ({
    name,
    rows: Array.from({ length: height }, (_, y) =>
      Array.from(
        { length: width },
        (_, x) => data[(c * height + y) * width + x],
      ),
    ),
  }));
}
export function observation(s: State, encoder: Encoder) {
  const board = visible(s);
  const vector = observe(encoder, new Grid(board), board);
  const schema = {
    width: 7,
    height: 7,
    channels: ["Voisinage centré sur la tête"],
    legend: "−1 obstacle, corps ou bord · 0 libre ou tête · 1 pomme",
  };
  const labels = [
    "Est",
    "Sud",
    "Ouest",
    "Nord",
    "Pomme X",
    "Pomme Y",
    "Longueur relative",
    "Inactivité",
  ];
  if (encoder === "v2")
    for (const action of ["Droit", "Gauche", "Droite"])
      for (const name of ["légalité", "sorties", "espace", "queue", "distance"])
        labels.push(action + " · " + name);
  if (labels.length + 49 !== vector.length) throw Error("Schéma inconnu");
  return {
    schema,
    vector,
    labels,
    planes: matrix(schema, vector.subarray(0, 49)),
  };
}
export interface Identity {
  agent: string;
  session: string;
  step: number;
  version: string;
  weights: string | null;
}
function codes(value: string) {
  return Array.from(value, (x) => x.charCodeAt(0));
}
function pack(m: Memory, reset = false) {
  return reset
    ? { seen: [], plan: "", expected: [], retry: 0 }
    : {
        seen: [...m.seen].map(([key, n]) => [n, ...codes(key)]),
        plan: m.plan,
        expected: codes(m.expected),
        retry: m.retry,
      };
}
export function request(
  identity: Identity,
  state: State,
  memory: Memory,
  level: Level,
) {
  if (identity.step !== state.steps + 1 || state.end_reason)
    throw Error("Décision indisponible");
  const { steps, moves, score, end_reason } = state;
  return {
    ...identity,
    level,
    contract: "2.0",
    rules: "serpentlab-m01-m02a-v1",
    state: { ...visible(state), steps, moves, score, end_reason },
    memory: pack(memory, !state.since),
  };
}
type Expected = { decision: Decision; after: Memory };
function same(data: unknown, expected: Record<string, unknown>) {
  return (
    !!data &&
    typeof data === "object" &&
    Object.entries(expected).every(
      ([k, v]) =>
        JSON.stringify((data as Record<string, unknown>)[k]) ===
        JSON.stringify(v),
    )
  );
}
function agrees(
  body: Body,
  data: Record<string, unknown>,
  { decision: d, after }: Expected,
) {
  const {
    states,
    depth,
    limited,
    repeat,
    extra,
    raw,
    reason,
    cause,
    invalid,
    plan,
    trigger,
    q,
  } = d;
  const values = data.q_values;
  if (
    q === null
      ? values !== null
      : !Array.isArray(values) ||
        values.length !== 3 ||
        !q.every(
          (v, i) =>
            Number.isFinite(values[i]) &&
            Math.abs(v - values[i]) <= 1e-5 * (1 + Math.abs(v)),
        )
  )
    return false;
  const board = body.state,
    grid = new Grid(board),
    child = grid.project(grid.node(board), d.turn);
  return (
    same(data, {
      raw,
      reason,
      cause,
      invalid,
      plan,
      trigger,
      q_order: q ? ["straight", "left", "right"] : null,
    }) &&
    same(data.search, { states, depth, limited, repeat, extra }) &&
    same(
      data.memory,
      pack(after, !child || !child.target || child.since >= 150),
    )
  );
}
type Body = ReturnType<typeof request>;
type Transport = (body: Body, signal: AbortSignal) => Promise<unknown>;
export class Check {
  private active?: AbortController;
  cancel() {
    this.active?.abort();
    this.active = undefined;
  }
  async run(
    body: Body,
    turn: number,
    send: Transport,
    timeout = 3000,
    expected?: Expected,
  ) {
    this.cancel();
    const active = (this.active = new AbortController());
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const waiting = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(Error("timeout"));
          active.abort();
        }, timeout);
        active.signal.addEventListener(
          "abort",
          () => reject(Error("cancelled")),
          { once: true },
        );
      });
      const data = (await Promise.race([
        send(body, active.signal),
        waiting,
      ])) as Record<string, unknown>;
      if (
        !data ||
        this.active !== active ||
        !(
          [
            "agent",
            "session",
            "step",
            "version",
            "weights",
            "level",
            "contract",
            "rules",
          ] as const
        ).every((k) => data[k] === body[k])
      )
        return "stale";
      if (typeof data.action !== "number" || ![0, 1, 2].includes(data.action))
        return "unavailable";
      return turn === data.action && (!expected || agrees(body, data, expected))
        ? "agree"
        : "disagree";
    } catch (e) {
      return this.active !== active
        ? "stale"
        : (e as Error)?.message === "timeout"
          ? "timeout"
          : "unavailable";
    } finally {
      clearTimeout(timer);
      if (this.active === active) this.active = undefined;
    }
  }
}
