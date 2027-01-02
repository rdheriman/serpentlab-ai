import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { check } from "../src/evolution/catalog.ts";
const read = (key) =>
  JSON.parse(readFileSync("src/evolution/" + key + ".json"));
export function assemble({ files, catalogue, v1, index, resources, include }) {
  const { titles, chapters, short, version } = read("story"),
    hashes = read("clips");
  const profiles = {},
    clips = {};
  const valid = JSON.parse(files.get("/m03/validation.json"));
  for (const m of Object.values(v1.models)) {
    const id = m.model_id === v1.aliases.best ? "G11000" : m.model_id;
    profiles[id] = {
      id,
      title: m.milestone === null ? "Prototype historique" : "G" + m.milestone,
      family: m.milestone === null ? "Prototype" : "V1",
      model: m.model_id,
      digest: m.standard.sha256,
      episodes: m.episodes,
      steps: m.transitions,
      milestone: m.milestone,
      policy: "A0",
      inputs: 57,
      plan: false,
      live: files.has("/m03/" + m.standard.path),
      validation: valid.find((v) => v.milestone === m.milestone)?.mean ?? null,
    };
  }
  for (const [id, p] of Object.entries(catalogue.agents)) {
    if (profiles[id]) continue;
    const model = catalogue.models[p.model];
    profiles[id] = {
      id,
      title: titles[id],
      family: id.split("-")[0],
      model: p.model,
      digest: model?.sha256 ?? null,
      episodes: null,
      steps: Number(p.model?.split("-").at(-1) ?? 0),
      milestone: null,
      policy: p.policy,
      inputs: model?.width ?? 0,
      plan: p.capabilities.plan,
      live: !model || files.has("/" + model.path),
      validation: null,
    };
  }
  for (const [file, hash] of Object.entries(hashes)) {
    assert.match(file, /^[\w-]+$/);
    const d = include(
      "story/" + file + ".json",
      "../resources/v2/story/" + file + ".json",
      hash,
    );
    assert(
      d &&
        d.version === 1 &&
        d.agent === file &&
        d.decisions.length === d.steps,
      "Scène manquante ou altérée · " + file,
    );
    const { steps, score, level, seed, end, collects } = d;
    const agent = file === v1.aliases.best ? "G11000" : file;
    assert(profiles[agent] && score === collects.length);
    clips[file] = { hash, agent, steps, score, level, seed, end, collects };
  }
  const pair = ["T4-42-250016-A0", "T4-42-250016-Q07"];
  assert.equal(profiles[pair[0]].digest, profiles[pair[1]].digest);
  const main = resources.results.rows.filter(
    (r) => r.phase === "natural" && r.lot === "test" && r.level === "all",
  );
  const raw = main.find((r) => r.agent === pair[0]),
    q = main.find((r) => r.agent === pair[1]);
  const result = {
    alone: raw.mean,
    assisted: q.mean,
    gap: raw.pair.gap,
    counts: raw.pair.results,
    n: q.n,
    wins: main.reduce((s, r) => s + r.ends.wins, 0),
    record: Math.max(...main.map((r) => r.record)),
  };
  const items = chapters.map(([id, clip, duration, title, intro, stops]) => {
    const c = clips[clip],
      summary = clip === "result";
    const origin = c ?? index?.scenes[summary ? "poursuite" : clip];
    assert(origin);
    const { seed, level } = origin;
    return {
      id,
      clip,
      actors: c ? [c.agent] : summary ? main.map((r) => r.agent) : pair,
      seed,
      level,
      duration,
      title,
      intro,
      stops,
      source: summary
        ? "M08-D"
        : c
          ? profiles[c.agent].family === "V1"
            ? "M01 · ONNX V1"
            : "M09-B"
          : "M09-A",
      protocol: summary
        ? "Test indépendant · fin naturelle"
        : c
          ? "Développement · fin naturelle"
          : "Développement · même départ",
    };
  });
  const story = check({
    version,
    profiles,
    clips,
    chapters: items,
    short,
    result,
  });
  files.set("/story/catalogue.json", Buffer.from(JSON.stringify(story)));
  return story;
}
