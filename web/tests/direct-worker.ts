// No expectations or prerecorded actions enter this isolated worker.
import { Models } from "../src/live/model.ts";
import { Session, type Settings } from "../src/live/session.ts";
import type { State } from "../src/engine.ts";

const net = new Models();
function record(s: State) {
  return JSON.stringify([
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
  ]);
}
async function digest(text: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(hash), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}
async function run(job: Settings, detail: boolean) {
  const t = performance.now();
  const game = new Session(job, await net.get(job.agent));
  const load = performance.now() - t;
  const lines: string[] = [],
    observations: string[] = [],
    events: string[] = [],
    measure: number[][] = [];
  const memory: string[] = [];
  while (!game.state.end_reason) {
    lines.push(record(game.state));
    const { decision: d, obs, next } = await game.inspect();
    observations.push(
      obs ? btoa(String.fromCharCode(...new Uint8Array(obs.buffer))) : "",
    );
    events.push(
      JSON.stringify([
        d.raw,
        d.turn,
        d.cause,
        d.reason,
        d.trigger,
        d.invalid,
        d.plan,
        d.states,
        d.depth,
        d.limited,
        d.repeat,
        d.extra,
        next.retry,
      ]),
    );
    if (detail)
      memory.push(
        JSON.stringify(game.memory, (_, v) => (v instanceof Map ? [...v] : v)),
      );
    measure.push([d.compute, d.search, ...(d.q ?? [])]);
    await game.advance();
  }
  lines.push(record(game.state));
  const proofs = await Promise.all(
    [lines, observations, events].map((v) => digest(v.join("\n"))),
  );
  return {
    load,
    measure,
    proofs,
    details: detail ? { lines, observations, events, memory } : null,
  };
}
self.onmessage = (e: MessageEvent<{ job: Settings; detail: boolean }>) => {
  void run(e.data.job, e.data.detail)
    .then((data) => self.postMessage(data))
    .catch((err: unknown) => self.postMessage({ error: String(err) }));
};
