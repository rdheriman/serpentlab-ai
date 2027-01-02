import { Models } from "./model.ts";
import { Session } from "./session.ts";
import type { Request, Reply } from "./channel.ts";
const models = new Models();
let current: Session | undefined,
  active = -1;
let counts: number[] = [];
async function respond(job: Request) {
  const { game, ticket, step, settings, limited } = job;
  const start = performance.now();
  const reply: Reply = { game, ticket, step, workerMs: 0 };
  try {
    if (game !== active) {
      if (step !== 0 || game < active) throw Error("Départ périmé");
      current = new Session(settings, await models.get(settings.agent));
      active = game;
      counts = [0];
    }
    if (
      !current ||
      !Number.isInteger(step) ||
      step < 0 ||
      step > counts.length ||
      (limited && step > 1500)
    )
      throw Error("Pas inattendu");
    if (step < current.state.steps || step > current.state.steps + 1)
      await current.restore(Math.min(step, counts.length - 1));
    if (step > current.state.steps) {
      const { decision: d } = await current.inspect();
      await current.advance();
      counts[step] =
        counts[step - 1] + Number(d.raw !== null && d.turn !== d.raw);
    }
    const state = current.state;
    const capped = limited && state.steps === 1500 && !state.end_reason;
    const decision =
      capped || state.end_reason ? null : (await current.inspect()).decision;
    // The browser clones these maps only for an explicit, paused inspection.
    if (job.inspect && decision) {
      const { next } = await current.inspect();
      reply.snapshot = { before: current.memory, after: next };
    }
    reply.frame = {
      state,
      capped,
      decision,
      interventions: settings.agent === "A6" ? null : counts[step],
    };
  } catch (err) {
    reply.error = err instanceof Error ? err.message : "Calcul impossible";
  }
  reply.workerMs = performance.now() - start;
  self.postMessage(reply);
}
self.onmessage = (e: MessageEvent<Request>) => void respond(e.data);
