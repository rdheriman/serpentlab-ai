import { exact, position, turns, type Grid, type Node } from "./grid.ts";

export interface Memory {
  seen: Map<string, number>;
  visits: Map<number, number>;
  plan: string;
  expected: string;
  retry: number;
}
export function empty(): Memory {
  return {
    seen: new Map(),
    visits: new Map(),
    plan: "",
    expected: "",
    retry: 0,
  };
}
export function preview(root: Node, m: Memory, q07: boolean) {
  const next: Memory = root.since
    ? { ...m, seen: new Map(m.seen), visits: new Map(m.visits) }
    : empty();
  const key = position(root),
    times = next.seen.get(key) ?? 0;
  next.seen.set(key, times + 1);
  const head = root.body[0];
  if (!q07) next.visits.set(head, (next.visits.get(head) ?? 0) + 1);
  const invalid = !!m.plan && (!root.since || m.expected !== exact(root));
  if (invalid) {
    next.plan = "";
    next.expected = "";
  }
  return { next, invalid, repeat: times > 0 };
}
export function commitPlan(g: Grid, root: Node, next: Memory, plan: string) {
  const turn = Number(plan[0]),
    child = g.project(root, turn);
  if (!child) throw Error("Plan illégal");
  next.plan = plan.slice(1);
  next.expected = next.plan ? exact(child) : "";
  return turn;
}
export function legal(g: Grid, root: Node) {
  const options = new Map<number, Node>();
  for (const turn of turns) {
    const child = g.project(root, turn);
    if (child) options.set(turn, child);
  }
  return options;
}
export function compare(a: number[], b: number[]) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
export function best<T>(choices: Iterable<T>, score: (t: T) => number[]) {
  let answer: T | undefined, rank: number[] | undefined;
  for (const item of choices) {
    const r = score(item);
    if (!rank || compare(r, rank) > 0) {
      answer = item;
      rank = r;
    }
  }
  return answer;
}
export function result(raw: number | null, next: Memory) {
  return {
    raw,
    turn: raw ?? 0,
    cause: "raw",
    reason: "",
    trigger: "",
    invalid: false,
    plan: "",
    states: 0,
    depth: 0,
    limited: false,
    repeat: false,
    extra: 0,
    next,
  };
}
export type Choice = ReturnType<typeof result>;
