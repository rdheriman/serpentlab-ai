import { encode, facing, step, type Point, type State } from "../engine.ts";

export type PublicBoard = Pick<
  State,
  "width" | "height" | "obstacles" | "body" | "direction" | "target" | "since"
>;
export function visible({
  width,
  height,
  obstacles,
  body,
  direction,
  target,
  since,
}: State): PublicBoard {
  return { width, height, obstacles, body, direction, target, since };
}
export function natural(s: State, turn: number) {
  const next = step(s, turn);
  return next.end_reason === "transition_limit"
    ? { ...next, end_reason: null }
    : next;
}
export interface Node {
  body: number[];
  free: bigint;
  dir: number;
  target: number;
  since: number;
}
export interface Space {
  area: number;
  exits: number;
  tail: boolean;
  distance: number;
}
export const turns = [0, 1, 2] as const;
export const position = (n: Node) =>
  String.fromCharCode(...n.body, n.dir, n.target);
export const exact = (n: Node) => position(n) + String.fromCharCode(n.since);
export function count(mask: bigint) {
  let n = 0;
  while (mask) {
    let v = Number(mask & 0xffffffffn);
    v -= (v >>> 1) & 0x55555555;
    v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
    n += (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
    mask >>= 32n;
  }
  return n;
}
// One padded layout per game. Index 0 is outside the board and denotes no visible fruit.
export class Grid {
  readonly stride: number;
  readonly width: bigint;
  readonly capacity: number;
  readonly floor: bigint;
  readonly bit: bigint[];
  readonly offsets: number[];
  constructor(view: PublicBoard) {
    this.stride = view.width + 2;
    this.width = BigInt(this.stride);
    this.offsets = [1, this.stride, -1, -this.stride];
    this.bit = Array.from(
      { length: this.stride * (view.height + 2) },
      (_, i) => 1n << BigInt(i),
    );
    this.floor = 0n;
    for (let y = 0; y < view.height; y++)
      for (let x = 0; x < view.width; x++)
        this.floor |= this.bit[this.index([x, y])];
    for (const xy of view.obstacles) this.floor ^= this.bit[this.index(xy)];
    this.capacity = count(this.floor);
  }
  index([x, y]: Point) {
    return (y + 1) * this.stride + x + 1;
  }
  node(v: PublicBoard): Node {
    const body = v.body.map((p) => this.index(p));
    let free = this.floor;
    for (const i of body) free ^= this.bit[i];
    return {
      body,
      free,
      dir: v.direction,
      target: v.target ? this.index(v.target) : 0,
      since: v.since,
    };
  }
  project(n: Node, a: number): Node | null {
    const dir = facing(n.dir, a),
      head = n.body[0] + this.offsets[dir],
      bit = this.bit[head];
    if (head === n.target)
      return {
        dir,
        body: [head, ...n.body],
        free: n.free ^ bit,
        target: 0,
        since: 0,
      };
    const available = n.free | this.bit[n.body.at(-1)!];
    if (!(available & bit)) return null;
    const body = n.body.slice();
    body.pop();
    body.unshift(head);
    return {
      dir,
      body,
      free: available ^ bit,
      target: n.target,
      since: n.since + 1,
    };
  }
  neighbors(mask: bigint) {
    return (
      (mask << 1n) | (mask >> 1n) | (mask << this.width) | (mask >> this.width)
    );
  }
  exits(n: Node) {
    return count(
      this.neighbors(this.bit[n.body[0]]) & (n.free | this.bit[n.body.at(-1)!]),
    );
  }
  flood(n: Node): Space {
    const tail = this.bit[n.body.at(-1)!];
    let open = n.free | tail,
      reached = this.bit[n.body[0]],
      layer = this.neighbors(reached) & open;
    const exits = count(layer);
    let distance = n.target ? -1 : 0,
      depth = 0;
    while (layer) {
      depth++;
      if (layer & this.bit[n.target]) distance = depth;
      reached |= layer;
      open ^= layer;
      layer = this.neighbors(layer) & open;
    }
    return { area: count(reached), exits, tail: !!(reached & tail), distance };
  }
  manhattan(n: Node) {
    if (!n.target) return 0;
    const w = this.stride,
      h = n.body[0],
      t = n.target;
    return (
      Math.abs((h % w) - (t % w)) +
      Math.abs(Math.floor(h / w) - Math.floor(t / w))
    );
  }
  distances(target: number) {
    const dist = new Int16Array(this.bit.length).fill(151);
    const queue = [target];
    dist[target] = 0;
    for (const v of queue)
      for (const d of this.offsets) {
        const x = v + d;
        if (dist[x] === 151 && this.floor & this.bit[x]) {
          dist[x] = dist[v] + 1;
          queue.push(x);
        }
      }
    return dist;
  }
  // Optimistic time-dependent reachability. Old segments vacate, waiting is allowed.
  reachable(n: Node, time: number, goal: bigint) {
    let reached = this.bit[n.body[0]],
      open = n.free | reached;
    for (let t = 1; t <= time; t++) {
      if (t <= n.body.length) open |= this.bit[n.body.at(-t)!];
      reached |= this.neighbors(reached) & open;
      if ((reached & goal) === goal) break;
    }
    return reached;
  }
}
export type Encoder = "v1" | "v2";
export function observe(version: Encoder, grid: Grid, v: PublicBoard) {
  if (v.width !== 15 || v.height !== 15) throw Error("Grille non validée");
  const base = encode({
    ...v,
    food_rng: 0,
    score: v.body.length - 3,
    end_reason: null,
    steps: 0,
    moves: 0,
  });
  if (version === "v1") return base;
  if (version !== "v2") throw Error("Encodage inconnu");
  const obs = new Float32Array(72);
  obs.set(base);
  const root = grid.node(v);
  for (const turn of turns) {
    const i = 57 + turn * 5;
    obs[i + 4] = -1;
    const n = grid.project(root, turn);
    if (!n) continue;
    obs[i] = 1;
    if (!n.free) {
      obs[i + 2] = 1;
      obs[i + 4] = 0;
      continue;
    }
    const space = grid.flood(n);
    obs[i + 1] = n.since < 150 ? space.exits / 3 : 0;
    obs[i + 2] = space.area / grid.capacity;
    obs[i + 3] = Number(space.tail);
    obs[i + 4] = space.distance < 0 ? -0.5 : space.distance / grid.capacity;
  }
  return obs;
}
