import { encode, start, type State, type Level } from "../engine.ts";
import { catalogue, predict } from "../inference.ts";
import { verified, type Agent } from "../live/model.ts";
import { natural } from "../replay-data.ts";
import { Timeline, type Display } from "../studio/timeline.ts";
import { manifest, type Chapter } from "./catalog.ts";
export const story = manifest();
export type Shot = Pick<Display, "state" | "decision">;
export interface Film {
  length: number;
  at: (step: number) => Promise<Shot[]>;
}
type Turn = [
  number | null,
  number,
  number[] | null,
  string,
  string,
  string,
  boolean,
];
async function read(file: string): Promise<Film> {
  if (file === "detour" || file === "poursuite") {
    const reader = new Timeline("replay");
    await reader.open(file);
    return {
      length: reader.max,
      at: async (step) => (await reader.read(step)).frames,
    };
  }
  const c = story.clips[file];
  const { decisions }: { decisions: Turn[] } = JSON.parse(
    new TextDecoder().decode(await verified("story/" + file + ".json", c.hash)),
  );
  const marks: State[] = [];
  let state = start(c.level, c.seed);
  for (let i = 0; i <= c.steps; i++) {
    if (i % 32 === 0) marks.push(state);
    if (i < c.steps) state = natural(state, decisions[i][1]);
  }
  if (
    state.end_reason !== c.end ||
    state.score !== c.score ||
    state.steps !== c.steps
  )
    throw Error("Fin incohérente");
  return {
    length: c.steps,
    async at(n) {
      let state = marks[Math.floor(n / 32)];
      while (state.steps < n) state = natural(state, decisions[state.steps][1]);
      if (!decisions[n]) return [{ state, decision: null }];
      const [raw, turn, q, reason, trigger, plan, invalid] = decisions[n];
      return [
        {
          state,
          decision: {
            raw,
            turn,
            q,
            reason,
            trigger,
            plan,
            invalid,
            cause: reason,
          },
        },
      ];
    },
  };
}
const cache = new Map<string, Promise<Film>>();
export function movie(file: string) {
  if (!cache.has(file))
    cache.set(
      file,
      read(file).catch((e) => {
        cache.delete(file);
        throw e;
      }),
    );
  return cache.get(file)!;
}
// One reusable worker for every live V2 chapter. No access to recorded decisions.
export class Director {
  private lane = new Timeline("solo");
  private serial = 0;
  cancel() {
    this.serial++;
    this.lane.cancel();
  }
  live(id: string, level: Level, seed: number): Film {
    this.cancel();
    const current = () => this.serial,
      version = this.serial,
      profile = story.profiles[id],
      lane = this.lane;
    if (!profile.live) throw Error("Poids locaux absents");
    if (profile.inputs === 57) {
      const states = [start(level, seed)];
      return {
        get length() {
          return states.length - 1;
        },
        async at(n) {
          const state = states[n];
          if (state.end_reason) return [{ state, decision: null }];
          const m = (await catalogue()).models[profile.model!];
          const { action, q } = await predict(m, encode(state));
          if (n === states.length - 1) states.push(natural(state, action));
          return [
            {
              state,
              decision: {
                q,
                raw: action,
                turn: action,
                reason: "raw",
                trigger: "",
                plan: "",
                cause: "raw",
                invalid: false,
              },
            },
          ];
        },
      };
    }
    lane.reset({ players: [id as Agent], level, seed });
    return {
      get length() {
        return lane.known;
      },
      async at(n) {
        const { frames } = await lane.read(n);
        if (version !== current()) throw Error("Annulé");
        lane.commit(n, frames);
        return frames;
      },
    };
  }
}
export function moment(c: Chapter, time: number) {
  const last = c.stops.at(-1)!;
  if (time >= last[0] - 0.45)
    return { count: last[1], caption: last[2], i: c.stops.length - 1 };
  const i = Math.max(0, c.stops.filter(([t]) => t <= time).length - 1),
    [t, n, title] = c.stops[i],
    next = c.stops[i + 1];
  const count =
    !next || next[2].startsWith("…")
      ? n
      : Math.floor(
          n +
            ((next[1] - n) * (time - t)) /
              (next[0] - t - (next === last ? 0.45 : 0)),
        );
  const cut = title.startsWith("…")
    ? `${c.stops[i - 1]?.[1] ?? 0} → ${n} · `
    : "";
  return { count, caption: cut + title.replace(/^… /, ""), i };
}
