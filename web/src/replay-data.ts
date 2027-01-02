import {
  argmax,
  start,
  step,
  type Level,
  type Snapshot,
  type State,
} from "./engine.ts";

// Pin the development selection, including the digests of game and inspection files.
export const indexHash =
  "9de4f8e62593d5ad900ec86bf6e4407afc1bc08915d5e690bedf3c95eb409b87";
export const raw = "T4-42-250016-A0",
  assisted = "T4-42-250016-Q07",
  witness = "G11000";
export const scenes = ["detour", "poursuite", "ouverture"] as const;
export type Key = (typeof scenes)[number];
type Agent = typeof raw | typeof assisted | typeof witness;
interface Entry {
  level: Level;
  seed: number;
  game: string;
  inspection: string;
}
interface GameTrack {
  agent: Agent;
  actions: string;
  steps: number;
  moves: number;
  end: State["end_reason"];
  changes: number;
  proof: string;
  score: number;
}
interface Game {
  version: number;
  level: Level;
  seed: number;
  first: number;
  initial: Snapshot;
  tracks: Record<Agent, GameTrack>;
}
type Event = [number, string, string, string, boolean];
interface Inspection {
  raw: string;
  q: string;
  events: Event[];
}
export interface Decision {
  q: number[];
  raw: number;
  action: number;
  reason: string;
  trigger: string;
  plan: string;
  invalidated: boolean;
}
export interface Track extends GameTrack {
  decisions: Decision[];
  checkpoints: State[];
  edits: number[];
  collects: number[];
}
export interface Pair {
  left: Track;
  right: Track;
  first: number;
  total: number;
  collects: number[];
  level: Level;
  seed: number;
}
const interval = 32;
function check(ok: boolean) {
  if (!ok) throw Error("Relecture incohérente");
}
async function hash(text: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export async function checked<T>(text: string, digest: string): Promise<T> {
  check((await hash(text)) === digest);
  return JSON.parse(text);
}

// The V1 time limit is a viewing option here. All natural ends take precedence.
export function natural(state: State, action: number): State {
  const next = step(state, action);
  return next.end_reason === "transition_limit"
    ? { ...next, end_reason: null }
    : next;
}
function record(s: State) {
  return [
    s.steps,
    s.moves,
    s.body,
    s.direction,
    s.target,
    s.obstacles,
    s.food_rng,
    s.since,
    s.score,
    s.end_reason,
  ];
}
export function stateAt(track: Track, played: number) {
  const n = Math.min(track.steps, played);
  let state = track.checkpoints[Math.floor(n / interval)];
  while (state.steps < n)
    state = natural(state, track.decisions[state.steps].action);
  return state;
}
export function atLimit(s: State, limited: boolean) {
  return limited && !s.end_reason && s.steps === 1500;
}
async function verify(
  initial: State,
  track: GameTrack,
  inspect: Inspection,
): Promise<Track> {
  const qData = new DataView(
    Uint8Array.from(atob(inspect.q), (c) => c.charCodeAt(0)).buffer,
  );
  const n = track.steps;
  check(
    qData.byteLength === 12 * n &&
      inspect.raw.length === n &&
      track.actions.length === n,
  );
  const checkpoints = [initial],
    decisions: Decision[] = [],
    edits: number[] = [],
    collects: number[] = [],
    lines: string[] = [];
  let s = initial,
    remaining = "",
    cursor = 0;
  for (let i = 0; i < n; i++) {
    const event = inspect.events[cursor];
    const [, reason, trigger, route, invalidated]: Event =
      event?.[0] === i + 1
        ? inspect.events[cursor++]
        : [i + 1, "raw", "", "", false];
    if (invalidated) remaining = "";
    const plan = reason === "route" ? route : remaining;
    const raw = Number(inspect.raw[i]),
      action = Number(track.actions[i]);
    check(
      (reason === "route" || reason === "follow") === !!plan &&
        (!plan || Number(plan[0]) === action),
    );
    remaining = plan.slice(1);
    const offsets = [12 * i, 12 * i + 4, 12 * i + 8],
      q = offsets.map((j) => qData.getFloat32(j, true));
    check(q.every(Number.isFinite) && argmax(q) === raw);
    decisions.push({ q, raw, action, reason, trigger, plan, invalidated });
    // Match the M01 transcript byte for byte, including the exact Q bit patterns.
    lines.push(
      JSON.stringify([
        record(s),
        offsets.map((j) => qData.getUint32(j, true)),
        raw,
        action,
        reason,
        trigger,
        plan,
        invalidated,
      ]) + "\n",
    );
    const next = natural(s, action);
    if (raw !== action) edits.push(i); // stop before an intervention
    if (next.score > s.score) collects.push(i + 1); // stop after a collection
    if (next.steps % interval === 0) checkpoints.push(next);
    s = next;
  }
  check(
    !remaining &&
      cursor === inspect.events.length &&
      edits.length === track.changes,
  );
  check(
    !!s.end_reason &&
      s.end_reason === track.end &&
      s.score === track.score &&
      s.moves === track.moves,
  );
  lines.push(JSON.stringify(record(s)));
  check((await hash(lines.join(""))) === track.proof);
  return { ...track, checkpoints, decisions, edits, collects };
}
export async function decode(
  key: Key,
  entry: Entry,
  gameText: string,
  inspectText: string,
) {
  const game = await checked<Game>(gameText, entry.game),
    inspection = await checked<Record<Agent, Inspection>>(
      inspectText,
      entry.inspection,
    );
  check(
    game.version === 1 &&
      game.level === entry.level &&
      game.seed === entry.seed &&
      game.seed >= 40000 &&
      game.seed <= 40049,
  );
  const init = start(game.level, game.seed);
  check(
    Object.entries(game.initial).every(
      ([k, v]) =>
        JSON.stringify(v) === JSON.stringify(init[k as keyof Snapshot]),
    ),
  );
  const ids: Agent[] =
    key === "detour" ? [raw, assisted, witness] : [raw, assisted];
  const tracks = new Map<Agent, Track>();
  for (const id of ids) {
    check(game.tracks[id].agent === id);
    tracks.set(id, await verify(init, game.tracks[id], inspection[id]));
  }
  const left = tracks.get(raw)!,
    right = tracks.get(assisted)!;
  check(!left.changes && right.edits[0] + 1 === game.first);
  for (let i = 0; i < game.first; i++) {
    const a = left.decisions[i],
      b = right.decisions[i];
    check(a.raw === b.raw && a.q.every((v, j) => Object.is(v, b.q[j])));
  }
  return { tracks, level: game.level, seed: game.seed };
}
export function pair(
  scene: Awaited<ReturnType<typeof decode>>,
  compareV1: boolean,
): Pair {
  const left = scene.tracks.get(compareV1 ? witness : raw)!,
    right = scene.tracks.get(assisted)!;
  const i = left.decisions.findIndex(
    (a, j) => a.action !== right.decisions[j]?.action,
  );
  check(
    i >= 0 &&
      i < right.steps &&
      JSON.stringify(stateAt(left, i)) === JSON.stringify(stateAt(right, i)),
  );
  return {
    left,
    right,
    level: scene.level,
    seed: scene.seed,
    first: i + 1,
    total: Math.max(left.steps, right.steps),
    collects: [...new Set([...left.collects, ...right.collects])].sort(
      (a, b) => a - b,
    ),
  };
}
async function read(name: string) {
  const response = await fetch("./replay/" + name);
  if (!response.ok) throw Error(name);
  return response.text();
}
export async function load(key: Key) {
  const index = await checked<{ scenes: Record<Key, Entry> }>(
    await read("index.json"),
    indexHash,
  );
  const [game, inspection] = await Promise.all([
    read(key + ".json"),
    read(key + ".inspect.json"),
  ]);
  return decode(key, index.scenes[key], game, inspection);
}
