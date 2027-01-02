import type { Memory } from "./memory.ts";
import type { State } from "../engine.ts";
import type { Decision, Settings } from "./session.ts";
export interface Request {
  game: number;
  ticket: number;
  settings: Settings;
  step: number;
  limited: boolean;
  inspect?: boolean;
}
export interface Frame {
  state: State;
  decision: Decision | null;
  capped: boolean;
  interventions: number | null;
}
export interface Reply {
  game: number;
  ticket: number;
  step: number;
  frame?: Frame;
  snapshot?: { before: Memory; after: Memory };
  error?: string;
  workerMs: number;
}
// One request in flight, at most one replacement. Cancellation invalidates
// the reply even when the input event arrives during a worker calculation.
export class Channel {
  private worker = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
  });
  private queued?: Request;
  private busy = false;
  private ticket = 0;
  private sent = 0;
  constructor(
    onReply: (reply: Reply, elapsed: number) => void,
    failed: () => void,
  ) {
    this.worker.onmessage = (e: MessageEvent<Reply>) => {
      this.busy = false;
      if (e.data.ticket === this.ticket)
        onReply(e.data, performance.now() - this.sent);
      this.flush();
    };
    this.worker.onerror = () => {
      this.cancel();
      this.busy = false;
      failed();
    };
  }
  cancel() {
    this.ticket++;
    this.queued = undefined;
  }
  send(job: Omit<Request, "ticket">) {
    this.queued = { ...job, ticket: ++this.ticket };
    this.flush();
  }
  private flush() {
    if (this.busy || !this.queued) return;
    this.sent = performance.now();
    this.busy = true;
    this.worker.postMessage(this.queued);
    this.queued = undefined;
  }
}
