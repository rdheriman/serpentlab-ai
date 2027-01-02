import type { Level } from "../engine.ts";
export interface Identity {
  id: string;
  title: string;
  family: string;
  model: string | null;
  digest: string | null;
  policy: string;
  inputs: number;
  steps: number;
  episodes: number | null;
  live: boolean;
  plan: boolean;
  milestone: number | null;
  validation: number | null;
}
export type Stop = [number, number, string];
export interface Chapter {
  id: string;
  title: string;
  actors: string[];
  clip: string;
  seed: number;
  level: Level;
  protocol: string;
  source: string;
  duration: number;
  stops: Stop[];
  intro: string;
}
export interface Story {
  version: 1;
  profiles: Record<string, Identity>;
  clips: Record<
    string,
    {
      hash: string;
      steps: number;
      agent: string;
      seed: number;
      level: Level;
      score: number;
      end: string;
      collects: number[];
    }
  >;
  chapters: Chapter[];
  short: Record<string, number>;
  result: {
    alone: number;
    assisted: number;
    gap: number;
    counts: number[];
    wins: number;
    record: number;
    n: number;
  };
}
export function check(story: Story) {
  const ok = (test: unknown) => {
    if (!test) throw Error("Référence du récit incompatible");
  };
  ok(story.version === 1);
  const ids = new Set<string>();
  for (const [id, p] of Object.entries(story.profiles)) {
    ok(p.id === id && p.title && p.policy && p.family && p.steps >= 0);
    ok(
      p.model
        ? /^[a-f0-9]{64}$/.test(p.digest ?? "") && [57, 72].includes(p.inputs)
        : p.inputs === 0 && !p.digest,
    );
    if (p.family === "V1")
      ok(p.episodes !== null && p.validation !== null && p.milestone !== null);
  }
  for (const [id, c] of Object.entries(story.clips)) {
    ok(
      /^[a-z0-9_-]+$/i.test(id) &&
        Object.hasOwn(story.profiles, c.agent) &&
        /^[a-f0-9]{64}$/.test(c.hash),
    );
    ok(
      ["0x1", "8x1", "4x3"].includes(c.level) &&
        Number.isInteger(c.seed) &&
        c.seed >= 40000 &&
        c.seed <= 40049,
    );
    ok(
      c.steps > 0 &&
        c.collects.length === c.score &&
        c.collects.every(
          (n, i, a) =>
            Number.isInteger(n) && n > (a[i - 1] ?? 0) && n <= c.steps,
        ),
    );
  }

  let seconds = 0,
    short = 0;
  for (const c of story.chapters) {
    ok(
      !ids.has(c.id) &&
        /^[a-z0-9-]+$/.test(c.id) &&
        c.title &&
        c.source &&
        c.protocol,
    );
    ids.add(c.id);
    ok(
      c.actors.length &&
        c.actors.every((a) => Object.hasOwn(story.profiles, a)),
    );
    ok(
      ["0x1", "8x1", "4x3"].includes(c.level) &&
        Number.isInteger(c.seed) &&
        c.seed >= 40000 &&
        c.seed <= 40049,
    );
    const clip = story.clips[c.clip];
    if (clip)
      ok(
        clip.agent === c.actors[0] &&
          clip.seed === c.seed &&
          clip.level === c.level &&
          clip.hash.length === 64,
      );
    else ok(["detour", "poursuite", "result"].includes(c.clip));
    const length =
      clip?.steps ??
      (c.clip === "detour" ? 2212 : c.clip === "poursuite" ? 3595 : 0);
    let t = -1,
      previous = 0;
    for (const [at, step, label] of c.stops) {
      ok(
        at > t &&
          at <= c.duration &&
          step >= previous &&
          step <= length &&
          Number.isInteger(step) &&
          label,
      );
      previous = step;
      t = at;
    }
    ok(t === c.duration && c.stops[0][0] === 0);
    seconds += c.duration;
    short += story.short[c.id] ?? 0;
  }
  ok(
    seconds === 180 &&
      short === 60 &&
      Object.keys(story.short).every((k) => ids.has(k) && story.short[k] > 0),
  );
  ok(
    story.chapters
      .filter((c) => story.profiles[c.actors[0]].family === "V1")
      .map((c) => story.profiles[c.actors[0]].milestone)
      .join() === "0,100,500,1000,2500,5000,8000,11000,12000",
  );
  ok(story.chapters.at(-1)?.clip === "result");
  ok(
    story.result.n === 300 &&
      story.result.counts.join() === "213,25,62" &&
      story.result.wins === 0 &&
      story.result.record === 172 &&
      story.result.gap.toFixed(2) === "15.77" &&
      story.result.assisted.toFixed(2) === "97.80" &&
      story.result.alone.toFixed(2) === "82.04",
  );
  return story;
}
declare const EVOLUTION: Story;
export function manifest() {
  return check(EVOLUTION);
}
