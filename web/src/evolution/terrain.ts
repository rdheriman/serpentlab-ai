import {
  delta,
  facing,
  start,
  type State,
  type Point,
  type Level,
} from "../engine.ts";

export interface Terrain {
  version: 1;
  name: string;
  width: number;
  height: number;
  seed: number;
  head: Point;
  direction: number;
  walls: Point[];
}
export const sizeLimit = 32768;
export function blank(width = 20, height = 20): Terrain {
  return {
    version: 1,
    width,
    height,
    name: "Mon terrain",
    head: [width >> 1, height >> 1],
    direction: 0,
    seed: 40010,
    walls: [],
  };
}
export function copyLevel(level: Level, seed: number): Terrain {
  const state = start(level, seed);
  return {
    ...blank(15, 15),
    name: "Copie · " + level,
    seed,
    walls: [...state.obstacles],
  };
}
const cell = (v: unknown): v is Point =>
  Array.isArray(v) && v.length === 2 && v.every(Number.isSafeInteger);
const inRange = (n: number, low: number, high: number) =>
  Number.isInteger(n) && n >= low && n <= high;
export function dimensions(w: number, h: number) {
  return inRange(w, 8, 30) && inRange(h, 8, 30);
}
function shape(v: Terrain) {
  if (
    !v ||
    v.version !== 1 ||
    Object.keys(v).sort().join() !== Object.keys(blank()).sort().join()
  )
    throw Error("Structure ou version inconnue");
  if (
    typeof v.name !== "string" ||
    !v.name.trim() ||
    v.name.length > 48 ||
    /[\p{Cc}\p{Cf}]/u.test(v.name)
  )
    throw Error("Nom requis · 48 caractères maximum");
  if (!dimensions(v.width, v.height))
    throw Error("Dimensions entières de 8 à 30");
  if (
    !inRange(v.seed, 40000, 40049) ||
    !inRange(v.direction, 0, 3) ||
    !cell(v.head)
  )
    throw Error("Départ incorrect");
  if (!Array.isArray(v.walls) || v.walls.length > 900 || !v.walls.every(cell))
    throw Error("Liste de murs invalide");
}
const key = ([x, y]: Point) => x + "," + y;
const locate = ([x, y]: Point) => `colonne ${x + 1}, ligne ${y + 1}`;
export function snake(t: Terrain): Point[] {
  const [dx, dy] = delta[t.direction];
  return [0, 1, 2].map((i) => [t.head[0] - i * dx, t.head[1] - i * dy]);
}
export function layout(t: Terrain) {
  shape(t);
  const { width, height, walls, head, direction } = t;
  const inside = ([x, y]: Point) => x >= 0 && y >= 0 && x < width && y < height;
  const blocked = new Set<string>();
  for (const wall of walls) {
    if (!inside(wall) || blocked.has(key(wall)))
      throw Error("Mur hors grille ou répété · " + locate(wall));
    blocked.add(key(wall));
  }
  const body = snake(t);
  for (const p of body) {
    if (!inside(p) || blocked.has(key(p)))
      throw Error("Corps initial impossible · " + locate(p));
  }
  const neighbours = ([x, y]: Point): Point[] =>
    delta.map(([a, b]) => [x + a, y + b]);
  const playable = (p: Point) => inside(p) && !blocked.has(key(p));
  const all: Point[] = [];
  let balance = 0;
  for (let i = 0; i < width * height; i++) {
    const p: Point = [i % width, Math.floor(i / width)];
    if (playable(p)) {
      all.push(p);
      balance += (p[0] + p[1]) % 2 ? 1 : -1;
    }
  }
  if (all.length <= 3) throw Error("Aucune place pour la pomme");
  const startMoves = [0, 1, 2].filter((a) =>
    playable(neighbours(head)[facing(direction, a)]),
  );
  if (!startMoves.length)
    throw Error("Aucun premier mouvement · " + locate(head));
  const seen = new Set([key(head)]),
    queue = [head];
  for (const p of queue)
    for (const n of neighbours(p)) {
      if (playable(n) && !seen.has(key(n))) {
        seen.add(key(n));
        queue.push(n);
      }
    }
  const isolated = all.find((p) => !seen.has(key(p)));
  if (isolated) throw Error("Zone déconnectée · " + locate(isolated));
  const gap = Math.abs(balance),
    impossible = gap > 1;
  const warning = impossible
    ? `Remplissage impossible · écart de ${gap} sur le damier`
    : startMoves.length === 1
      ? "Attention · un seul premier mouvement"
      : !startMoves.includes(0)
        ? "Attention · tournez dès le départ"
        : "Jouable · victoire non garantie";
  return {
    body,
    free: all.filter((p) => !body.some((q) => key(q) === key(p))),
    warning,
    impossible,
    startMoves,
  };
}
export function initial(t: Terrain): State {
  const { body, free } = layout(t);
  // M01 consumes one draw for food independently of terrain generation.
  const { food_rng } = start("0x1", t.seed);
  return {
    width: t.width,
    height: t.height,
    body,
    direction: t.direction,
    target: free[Math.floor((food_rng * free.length) / 4294967296)],
    food_rng,
    obstacles: t.walls,
    score: 0,
    since: 0,
    steps: 0,
    moves: 0,
    end_reason: null,
  };
}
export function parse(text: string): Terrain {
  if (new TextEncoder().encode(text).length > sizeLimit)
    throw Error("Fichier trop volumineux");
  let value: Terrain;
  try {
    value = JSON.parse(text);
  } catch {
    throw Error("JSON illisible");
  }
  layout(value);
  return value;
}
export function line(a: Point, b: Point) {
  const n = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
  return Array.from(
    { length: n + 1 },
    (_, i): Point =>
      [0, 1].map((j) => Math.round(a[j] + ((b[j] - a[j]) * i) / (n || 1))) as [
        number,
        number,
      ],
  );
}
const storageKey = "serpentlab.terrains.v1";
export function library(): Terrain[] {
  const data: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  if (!Array.isArray(data) || data.length > 32)
    throw Error("Bibliothèque illisible");
  return data.map((item) => parse(JSON.stringify(item)));
}
export function store(data: Terrain[]) {
  if (data.length > 32) throw Error("Bibliothèque pleine · 32 terrains");
  localStorage.setItem(storageKey, JSON.stringify(data));
}
