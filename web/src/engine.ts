// Pure M01 snapshots. Coordinates are (x, y), row-major from the top left.
export type Point = readonly [number, number];
export type Level = "0x1" | "8x1" | "4x3";
export type End =
  | "self_collision"
  | "obstacle"
  | "out_of_bounds"
  | "inactivity"
  | "win"
  | "transition_limit"
  | null;
export interface Board {
  width: number;
  height: number;
}
export interface Snapshot {
  body: readonly Point[];
  direction: number;
  target: Point | null;
  obstacles: readonly Point[];
  food_rng: number;
  since: number;
  score: number;
  end_reason: End;
}
export interface State extends Snapshot, Board {
  steps: number;
  moves: number;
}
export const standard: Board = { width: 15, height: 15 };
export const levels: Level[] = ["0x1", "8x1", "4x3"];
export const delta: Point[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
export const facing = (dir: number, action: number) =>
  (dir + [0, 3, 1][action]) % 4;
const same = ([x, y]: Point, p: Point | null) =>
  p !== null && x === p[0] && y === p[1];
const contains = (cells: readonly Point[], p: Point) =>
  cells.some((c) => same(c, p));
const inside = ({ width, height }: Board, [x, y]: Point) =>
  x >= 0 && y >= 0 && x < width && y < height;
const centre = ({ width, height }: Board): Point => [width >> 1, height >> 1];
const cells = ({ width, height }: Board): Point[] =>
  Array.from({ length: width * height }, (_, i) => [
    i % width,
    Math.floor(i / width),
  ]);
function draw(state: number, n: number): [number, number] {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  state >>>= 0;
  return [Math.floor((state * n) / 4294967296), state];
}
function connected(b: Board, body: readonly Point[], obstacles: Point[]) {
  const key = ([x, y]: Point) => x + b.width * y;
  const visited = new Set([...body, ...obstacles].map(key));
  const queue = [body[0]];
  for (const [x, y] of queue)
    for (const [dx, dy] of delta) {
      const cell: Point = [x + dx, y + dy];
      if (inside(b, cell) && !visited.has(key(cell))) {
        visited.add(key(cell));
        queue.push(cell);
      }
    }
  return visited.size === b.width * b.height;
}
function terrain(b: Board, body: readonly Point[], level: Level, seed: number) {
  const [count, length] = level.split("x").map(Number);
  const [cx, cy] = centre(b);
  const segments: Point[][] = [];
  if (!count) return [];
  for (const [x, y] of cells(b)) {
    for (const [dx, dy] of delta.slice(0, length === 1 ? 1 : 2)) {
      const s = Array.from({ length }, (_, i): Point => [
        x + i * dx,
        y + i * dy,
      ]);
      if (
        s.every(
          ([a, c]) =>
            a > 0 &&
            c > 0 &&
            a < b.width - 1 &&
            c < b.height - 1 &&
            (Math.abs(a - cx) > 2 || Math.abs(c - cy) > 1),
        )
      )
        segments.push(s);
    }
  }
  let rng = (Math.imul(seed, 2654435761) ^ 0x9e3779b9) >>> 0 || 1;
  for (let attempt = 0; attempt < 32; attempt++) {
    const obstacles: Point[] = [];
    for (let i = 0; i < count; i++) {
      const choices = segments.filter((s) =>
        s.every(([x, y]) =>
          obstacles.every(
            ([a, c]) => Math.abs(x - a) > 1 || Math.abs(y - c) > 1,
          ),
        ),
      );
      if (!choices.length) break;
      const [index, next] = draw(rng, choices.length);
      rng = next;
      obstacles.push(...choices[index]);
    }
    if (obstacles.length === count * length && connected(b, body, obstacles))
      return obstacles.sort(([x, y], [a, c]) => x - a || y - c);
  }
  throw Error("Placement des obstacles impossible.");
}
function place(
  b: Board,
  body: readonly Point[],
  obstacles: readonly Point[],
  rng: number,
) {
  const free = cells(b).filter(
    (p) => !contains(body, p) && !contains(obstacles, p),
  );
  if (!free.length) return { target: null, food_rng: rng };
  const [index, food_rng] = draw(rng, free.length);
  return { target: free[index], food_rng };
}
export function start(level: Level, seed: number, b = standard): State {
  if (
    !Number.isInteger(seed) ||
    !levels.includes(level) ||
    !Number.isInteger(b.width) ||
    !Number.isInteger(b.height) ||
    b.width < 5 ||
    b.height < 3
  )
    throw Error("Configuration invalide.");
  const [x, y] = centre(b);
  const body: Point[] = [
    [x, y],
    [x - 1, y],
    [x - 2, y],
  ];
  const obstacles = terrain(b, body, level, seed);
  const rng = (Math.imul(seed, 2246822519) ^ 0x85ebca6b) >>> 0 || 1;
  return {
    ...b,
    body,
    obstacles,
    ...place(b, body, obstacles, rng),
    since: 0,
    score: 0,
    direction: 0,
    steps: 0,
    moves: 0,
    end_reason: null,
  };
}
export function step(s: State, a: number): State {
  if (s.end_reason || ![0, 1, 2].includes(a)) throw Error("Action invalide.");
  const steps = s.steps + 1,
    direction = facing(s.direction, a),
    [dx, dy] = delta[direction];
  const head: Point = [s.body[0][0] + dx, s.body[0][1] + dy];
  const collected = same(head, s.target);
  const tail = collected ? s.body : s.body.slice(0, -1);
  const collision = !inside(s, head)
    ? "out_of_bounds"
    : contains(s.obstacles, head)
      ? "obstacle"
      : contains(tail, head)
        ? "self_collision"
        : null;
  if (collision) return { ...s, steps, end_reason: collision };
  const body = [head, ...tail],
    since = collected ? 0 : s.since + 1;
  const food = collected
    ? place(s, body, s.obstacles, s.food_rng)
    : { target: s.target, food_rng: s.food_rng };
  return {
    ...s,
    ...food,
    steps,
    moves: s.moves + 1,
    body,
    direction,
    since,
    score: s.score + Number(collected),
    end_reason:
      food.target === null
        ? "win"
        : since >= 150
          ? "inactivity"
          : steps >= 1500
            ? "transition_limit"
            : null,
  };
}
export function encode(s: State) {
  const obs = new Float32Array(57);
  const [x, y] = s.body[0],
    blocked = [...s.body.slice(1), ...s.obstacles];
  for (let i = 0; i < 49; i++) {
    const p: Point = [x + (i % 7) - 3, y + Math.floor(i / 7) - 3];
    obs[i] =
      !inside(s, p) || contains(blocked, p) ? -1 : same(p, s.target) ? 1 : 0;
  }
  obs[49 + s.direction] = 1;
  if (s.target) {
    obs[53] = (s.target[0] - x) / s.width;
    obs[54] = (s.target[1] - y) / s.height;
  }
  obs[55] = s.body.length / (s.width * s.height);
  obs[56] = s.since / 150;
  return obs;
}
export const argmax = (q: readonly number[]) => q.indexOf(Math.max(...q));
