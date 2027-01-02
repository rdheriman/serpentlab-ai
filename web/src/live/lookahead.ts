import {
  type Grid,
  type Node,
  type Space,
  turns,
  count,
  position,
} from "./grid.ts";
import { best, legal, preview, result, type Memory } from "./memory.ts";

// Count the root attempts before sharing the remaining quota across legal turns.
function explore(
  g: Grid,
  first: Node,
  sp: Space,
  depth: number,
  quota: number,
  late: boolean,
) {
  let used = 0,
    longest = 1,
    witness: boolean | undefined;
  const finish = (status: string, tail = false, limited = false) => ({
    status,
    tail,
    limited,
    used,
    longest,
  });
  if (!first.free) return finish("win");
  if (first.since >= 150 || !sp.exits) return finish("trapped");
  if (!first.target) return finish("collection", sp.tail);
  const stack = [{ n: first, ply: 1 }];
  while (stack.length) {
    const { n, ply } = stack.pop()!;
    longest = Math.max(longest, ply);
    if (n.since >= 150) continue;
    if (!n.target || ply === depth) {
      if (!n.free) return finish("win");
      if (!g.exits(n)) continue;
      if (!n.target) return finish("collection", g.flood(n).tail);
      if (witness === undefined) {
        witness = g.flood(n).tail;
        if (!late || g.manhattan(first) > depth - 1)
          return finish("horizon", witness);
      }
      continue;
    }
    const children: Node[] = [];
    for (const turn of turns) {
      if (used === quota)
        return witness !== undefined
          ? finish("horizon", witness, true)
          : finish("budget", false, true);
      const next = g.project(n, turn);
      if (next) {
        used++;
        children.push(next);
      }
    }
    children.sort((a, b) => g.manhattan(a) - g.manhattan(b));
    for (const child of children.reverse())
      stack.push({ n: child, ply: ply + 1 });
  }
  return witness === undefined ? finish("trapped") : finish("horizon", witness);
}
function release(g: Grid, n: Node, span: number) {
  let open = n.free;
  for (const p of n.body.slice(-span)) open |= g.bit[p];
  let reached = g.bit[n.body[0]],
    layer = g.neighbors(reached) & open;
  while (layer) {
    reached |= layer;
    layer = g.neighbors(layer) & open & ~reached;
  }
  return count(reached) / (count(open) + 1);
}
// D0 always evaluates its progressive base, even while following a route.
// A6 uses the original adaptive quotas and no neural term.
export function evaluate(
  g: Grid,
  root: Node,
  q: number[] | null,
  raw: number | null,
  m: Memory,
) {
  const { next, invalid, repeat } = preview(root, m, false);
  const d = result(raw, next);
  d.states = 3;
  d.repeat = repeat;
  d.invalid = invalid;
  const size = root.body.length * 100;
  const stage = [25, 50, 65, 80].filter((t) => size >= t * g.capacity).length;
  const late = q ? stage >= 2 : size >= 75 * g.capacity;
  const cap = q ? [96, 96, 192, 384, 768][stage] : late ? 384 : 96;
  const safe = legal(g, root);
  const options = Array.from(safe, ([a, n]) => ({ a, n, sp: g.flood(n) }));
  if (!safe.size) {
    d.cause = "forced";
    return { d, options };
  }
  const high = q ? Math.max(...options.map((o) => q[o.a])) : 0;
  const deep =
    late ||
    repeat ||
    options.some(({ sp, n }) => {
      const possible = g.capacity - n.body.length + 2;
      return (
        sp.exits <= 1 ||
        !sp.tail ||
        (q ? sp.area < 0.8 * possible : sp.area / possible < 0.75)
      );
    });
  const near = options.some(({ sp }) => sp.distance >= 0 && sp.distance <= 2);
  d.depth = deep ? (q ? [8, 9, 14, 22, 36][stage] : 8) : near ? 4 : 0;
  const quota = Math.floor((cap - 3) / safe.size);
  const ranks = new Map<number, number[]>();
  for (const { a, n, sp } of options) {
    const area = sp.area / (g.capacity - n.body.length + 2);
    const distance = sp.distance >= 0 ? sp.distance : 26 + 0.1 * g.manhattan(n);
    let score: number;
    if (q) {
      score =
        [9, 18, 22, 30, 32][stage] * area +
        [13, 17, 23, 24, 25][stage] * Number(sp.tail);
      score += [0.25, 0.6, 0.85, 1, 1][stage] * sp.exits - distance;
      score += 0.65 * Math.max(-4, q[a] - high);
      if (!n.target) score += [0, 1.6, 2, 2, 2][stage] * sp.exits;
    } else
      score = 10 * area + 16 * Number(sp.tail) + 0.35 * sp.exits - distance;
    if (n.target) {
      score -= (q ? 24 : 22) * (next.seen.get(position(n)) ?? 0);
      if (repeat) score -= (q ? 3 : 2.5) * (next.visits.get(n.body[0]) ?? 0);
    }
    if (q && stage >= 3) score += 20 * release(g, n, stage === 3 ? 8 : 16);
    let priority = 3;
    if (d.depth) {
      const found = explore(g, n, sp, d.depth, quota, late);
      d.states += found.used;
      d.limited ||= found.limited;
      if (found.status === "trapped") {
        priority = 1;
        score += found.longest;
      } else if (found.status === "budget") priority = 2;
      else if (found.status === "win") priority = 5;
      else {
        if (found.tail) score += q ? [3, 5, 8, 10, 12][stage] : 4;
        if (found.status === "collection") {
          score += 3;
          if (late && (!q || found.tail)) priority = 4;
        }
      }
    } else if (!q && !sp.exits) priority = 1;
    if (!n.free) priority = 6;
    else if (n.since === 150) priority = 0;
    ranks.set(a, [priority, score]);
  }
  d.turn = best(safe.keys(), (a) => ranks.get(a)!)!;
  d.cause =
    raw === null
      ? "no_network"
      : d.turn === raw
        ? "raw"
        : !safe.has(raw)
          ? "collision"
          : !safe.get(d.turn)!.free
            ? "win"
            : safe.get(raw)!.since === 150
              ? "inactivity"
              : repeat
                ? "repeat"
                : ranks.get(d.turn)![0] > ranks.get(raw)![0]
                  ? "lookahead"
                  : "space";
  return { d, options };
}
