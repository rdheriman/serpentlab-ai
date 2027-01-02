import { count, exact, position, turns, type Node, type Grid } from "./grid.ts";
import {
  best,
  commitPlan,
  legal,
  preview,
  result,
  type Choice,
  type Memory,
} from "./memory.ts";

interface Path {
  n: Node;
  path: string;
}
function estimate(g: Grid, { n, path }: Path, d: Choice, q: number[]) {
  // Reachability allows waits and removes old segments. No new fruit is drawn.
  const size = g.capacity - n.body.length;
  const late = size - count(g.reachable(n, 150, n.free) & n.free);
  const exits = g.exits(n),
    tail = g.flood(n).tail;
  const stack = [{ node: n, depth: 0, branches: 0 }];
  const start = d.states;
  let depth = 0,
    branches = 0,
    status = "trapped";
  while (stack.length) {
    const item = stack.pop()!;
    if (item.depth > depth) {
      depth = item.depth;
      branches = item.branches;
    }
    if (item.depth === 8) {
      status = "survived";
      break;
    }
    if (d.states - start >= 20 || d.states === 512) {
      status = "unknown";
      break;
    }
    d.states++;
    const children = turns
      .map((t) => g.project(item.node, t))
      .filter((v): v is Node => !!v);
    // Stable sort followed by LIFO is significant for ties.
    for (const node of children.sort((a, b) => g.exits(a) - g.exits(b))) {
      stack.push({
        node,
        depth: item.depth + 1,
        branches: item.branches + Number(children.length > 1),
      });
    }
  }
  return {
    path,
    status,
    late,
    rank: [
      +!size,
      +(status === "survived"),
      +(status !== "trapped"),
      depth,
      -late / Math.max(1, size),
      +tail,
      0,
      Math.min(exits, 2),
      -path.length,
      branches,
      q[Number(path[0])],
    ],
  };
}
function beam(g: Grid, root: Node, d: Choice, q: number[]) {
  const dist = g.distances(root.target),
    goals: Path[] = [];
  if (dist[root.body[0]] > 150 - root.since) return goals;
  let layer: Path[] = [{ n: root, path: "" }];
  const seen = new Set([exact(root)]);
  const order = [...turns].sort((a, b) => q[b] - q[a]);
  while (layer.length) {
    const candidates: (Path & { h: number; exits: number })[] = [];
    for (const { n, path } of layer) {
      if (d.states >= 512 - 116) {
        d.limited = true;
        return goals;
      }
      d.states++;
      for (const a of order) {
        const child = g.project(n, a);
        if (!child) continue;
        if (!child.target) {
          goals.push({ n: child, path: path + a });
          if (!child.free || goals.length === 4) return goals;
          continue;
        }
        const h = dist[child.body[0]];
        if (h + child.since > 150) continue;
        const key = exact(child);
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({ n: child, path: path + a, h, exits: g.exits(child) });
      }
    }
    if (goals.length && layer[0].path.length + 1 >= goals[0].path.length + 2) {
      d.limited = true;
      return goals;
    }
    if (candidates.length > 12) d.limited = true;
    layer = candidates
      .sort((a, b) => a.h - b.h || b.exits - a.exits)
      .slice(0, 12);
  }
  return goals;
}
export function survival(
  g: Grid,
  root: Node,
  q: number[],
  raw: number,
  memory: Memory,
): Choice {
  const { next, repeat, invalid } = preview(root, memory, true);
  const d = result(raw, next);
  d.repeat = repeat;
  d.invalid = invalid;
  const finish = (turn: number, reason: string) => {
    d.turn = turn;
    d.reason = reason;
    d.cause = reason;
    return d;
  };
  if (next.plan) {
    d.plan = next.plan;
    return finish(commitPlan(g, root, next, d.plan), "follow");
  }
  d.states = 1;
  const safe = legal(g, root);
  if (!safe.size) return finish(raw, "forced");
  const fruit = [...safe.keys()].find((a) => !safe.get(a)!.target);
  if (fruit !== undefined && !safe.get(fruit)!.free)
    return finish(fruit, "win");
  const remaining = 150 - root.since,
    dense = root.body.length * 100 >= 50 * g.capacity;
  const preferred = safe.has(raw) ? raw : best(safe.keys(), (a) => [q[a]])!;
  const delay =
    root.since >= (dense ? 48 : 68) || remaining <= g.manhattan(root) + 22;
  d.trigger = repeat
    ? "repeat"
    : !safe.has(raw)
      ? "collision"
      : delay && (root.since >= next.retry || remaining <= 2)
        ? "deadline"
        : fruit === preferred
          ? "growth"
          : dense &&
              g.exits(safe.get(preferred)!) <= 1 &&
              root.since >= next.retry
            ? "partition"
            : "";
  if (!d.trigger) {
    d.turn = preferred;
    if (invalid) d.reason = "invalidated";
    return d;
  }
  const proposals: ReturnType<typeof estimate>[] = [];
  if (fruit !== undefined)
    proposals.push(
      estimate(g, { n: safe.get(fruit)!, path: String(fruit) }, d, q),
    );
  const direct = proposals[0];
  if (!direct || direct.status !== "survived" || direct.late > 0) {
    for (const path of beam(g, root, d, q)) {
      if (!proposals.some((p) => p.path === path.path))
        proposals.push(estimate(g, path, d, q));
    }
  }
  const choice = best(proposals, (p) => p.rank);
  const viable = [...safe.keys()].filter((a) => {
    const n = safe.get(a)!;
    return a !== fruit && n.since < 150 && (!n.free || g.exits(n) > 0);
  });
  const avoid = choice?.status === "trapped" && viable.length > 0;
  if (choice && !avoid) {
    d.plan = choice.path;
    return finish(commitPlan(g, root, next, d.plan), "route");
  }
  next.retry = root.since + 8;
  const reason = avoid
    ? "avoid_trap"
    : !viable.length
      ? "no_better_option"
      : "fallback";
  if (viable.includes(preferred) && !repeat) return finish(preferred, reason);
  const alt = best(viable, (a) => {
    const n = safe.get(a)!,
      area = g.flood(n);
    return [
      +!next.seen.has(position(n)),
      +area.tail,
      area.area,
      area.exits,
      q[a],
      -g.manhattan(n),
    ];
  });
  return finish(alt ?? fruit ?? preferred, reason);
}
