import { exact, turns, type Grid, type Node } from "./grid.ts";
import { best, commitPlan, type Choice, type Memory } from "./memory.ts";
import { evaluate } from "./lookahead.ts";

interface Path {
  n: Node;
  path: string;
}
function search(g: Grid, root: Node, d: Choice) {
  const lower = g.distances(root.target),
    target = g.bit[root.target];
  const remaining = 150 - root.since;
  if (
    lower[root.body[0]] > remaining ||
    !(g.reachable(root, remaining, target) & target)
  )
    return;
  let layer: Path[] = [{ n: root, path: "" }];
  const seen = new Set([exact(root)]);
  const goals: { path: string; rank: number[]; protected: boolean }[] = [];
  outer: while (layer.length) {
    const candidates: (Path & { dist: number; exits: number })[] = [];
    for (const { n, path } of layer) {
      if (d.extra === 512) break outer;
      d.extra++;
      for (const turn of turns) {
        const child = g.project(n, turn);
        if (!child) continue;
        if (!child.target) {
          const { exits, tail, area } = g.flood(child);
          const win = !child.free,
            secure = win || !!(tail && exits);
          goals.push({
            path: path + turn,
            rank: [
              +win,
              Number(exits > 0),
              +tail,
              exits,
              area,
              -path.length - 1,
            ],
            protected: secure,
          });
          if (secure || goals.length === 8) break outer;
          continue;
        }
        const dist = lower[child.body[0]];
        if (dist + child.since > 150) continue;
        const key = exact(child);
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({
          n: child,
          path: path + turn,
          dist,
          exits: g.exits(child),
        });
      }
    }
    layer = candidates
      .sort((a, b) => a.dist - b.dist || b.exits - a.exits)
      .slice(0, 12);
  }
  return best(goals, (o) => o.rank);
}
export function deadline(
  g: Grid,
  root: Node,
  q: number[],
  raw: number,
  memory: Memory,
) {
  const { d, options } = evaluate(g, root, q, raw, memory);
  const win = options.find((o) => !o.n.free);
  if (win) {
    d.turn = win.a;
    d.next.plan = "";
    d.next.expected = "";
    d.reason = d.cause = "win";
    return d;
  }
  if (!d.next.plan) {
    const risk = options.some(
      ({ a, sp }) =>
        a === d.turn && (!sp.tail || sp.exits <= 1 || sp.distance === -1),
    );
    const size = root.body.length * 100;
    const dense = size >= 60 * g.capacity;
    if (!(d.repeat || dense || (risk && size >= 45 * g.capacity))) return d;
    if (root.since % 12 && !(d.repeat && root.since % 4 === 0)) return d;
    d.trigger = d.repeat ? "repeat" : dense ? "density" : "risk";
    const route = search(g, root, d);
    if (!route?.protected) {
      d.reason = route ? "defer" : "fallback";
      return d;
    }
    d.plan = route.path;
    d.reason = "protected";
  } else {
    d.plan = d.next.plan;
    d.reason = "follow";
  }
  const turn = commitPlan(g, root, d.next, d.plan);
  if (turn !== d.turn) d.cause = "route";
  d.turn = turn;
  return d;
}
