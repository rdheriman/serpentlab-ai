import { fingerprint, passed } from "./live-proof.mjs";
// Controller only. The static test origin contains no oracle or replay file.
import {
  readFileSync as read,
  writeFileSync as write,
  mkdirSync,
  existsSync,
} from "node:fs";
import { gunzipSync } from "node:zlib";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { build } from "vite";
import { chromium } from "playwright";
import { signature } from "../src/live/model.ts";

const root = "../runs/m09b/",
  hash = (b) => createHash("sha256").update(b).digest("hex");
const refs = JSON.parse(read(root + "reference.json"));
const catalogue = read(root + "onnx/catalogue.json");
assert.equal(hash(catalogue), signature);
const files = new Map([
  ["/", Buffer.from("<!doctype html><title>SerpentLab</title>")],
  ["/live/catalogue.json", catalogue],
]);
for (const m of Object.values(JSON.parse(catalogue).models)) {
  const bytes = read(
    m.width === 57
      ? "../artifacts/m03/v1/models/best-11000.onnx"
      : root + "onnx/" + m.path.split("/").at(-1),
  );
  assert.equal(hash(bytes), m.sha256);
  files.set("/" + m.path, bytes);
}
const built = await build({
  configFile: false,
  envDir: false,
  publicDir: false,
  logLevel: "error",
  build: {
    write: false,
    rolldownOptions: {
      input: "tests/direct-worker.ts",
      output: { entryFileNames: "worker.js" },
    },
  },
});
for (const file of built.output) {
  const bytes = Buffer.from(file.type === "chunk" ? file.code : file.source);
  assert(
    !bytes.includes("replay/") &&
      !bytes.includes("runs/") &&
      !bytes.includes(process.env.HOME + "/"),
  );
  files.set("/" + file.fileName, bytes);
}
const inventory = Object.fromEntries(
  [...files].map(([path, b]) => [path, hash(b)]),
);
const revision = hash(JSON.stringify(inventory));
const folder = root + "browser/" + revision + "/";
mkdirSync(folder, { recursive: true });
write(folder + "build.json", JSON.stringify(inventory, null, 2));
const server = createServer((req, res) => {
  if (!files.has(req.url)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.setHeader(
    "Content-Type",
    req.url.endsWith(".js")
      ? "text/javascript"
      : req.url.endsWith(".wasm")
        ? "application/wasm"
        : req.url === "/"
          ? "text/html"
          : "application/octet-stream",
  );
  res.end(files.get(req.url));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port + "/";
let browser;
const save = (name, v) => write(folder + name, JSON.stringify(v, null, 1));
const reports = {};
const stats = {};
function percentile(xs, p) {
  xs.sort((a, b) => a - b);
  return xs[Math.ceil(xs.length * p) - 1] ?? null;
}
try {
  browser = await chromium.launch({
    channel: "chromium",
    headless: true,
    args: ["--disable-dev-shm-usage"],
  });
  const page = await browser.newPage();
  page.on("pageerror", console.error);
  page.on("console", (m) => console.log(m.text().slice(0, 180)));
  await page.route("**/*", (r) =>
    r.request().url().startsWith(origin) ? r.continue() : r.abort(),
  );
  await page.goto(origin);
  await page.evaluate(() => {
    window.driver = new Worker("/worker.js", { type: "module" });
  });
  const run = (job, detail = false) =>
    page.evaluate(
      ({ job, detail }) =>
        new Promise((resolve, reject) => {
          window.driver.onerror = (e) => reject(Error(e.message));
          window.driver.onmessage = (e) =>
            e.data.error ? reject(Error(e.data.error)) : resolve(e.data);
          window.driver.postMessage({ job, detail });
        }),
      { job, detail },
    );
  for (const [stem, ref] of Object.entries(refs).sort(
    ([, a], [, b]) => a.seed - b.seed,
  )) {
    const { agent, level, seed } = ref,
      job = { agent, level, seed };
    const path = folder + stem + ".json";
    if (!existsSync(path)) {
      const bytes = read(root + "reference/" + stem + ".json.gz");
      assert.equal(hash(bytes), ref.sha);
      const { frames, final } = JSON.parse(gunzipSync(bytes));
      const expected = [
        frames.map((f) => JSON.stringify(f[0])).concat(JSON.stringify(final)),
        frames.map((f) => f[1] ?? ""),
        frames.map((f) => JSON.stringify(f[4])),
      ];
      const out = await run(job);
      const proofs = expected.map((a) => hash(a.join("\n")));
      let worst = 0,
        first = Infinity;
      for (let i = 0; i < Math.min(frames.length, out.measure.length); i++) {
        const q = frames[i][2] ?? [],
          actual = out.measure[i].slice(2);
        if (q.length !== actual.length) first = Math.min(first, i);
        q.forEach((v, k) => {
          const err = Math.abs(actual[k] - v);
          worst = Math.max(worst, err);
          if (!(err <= 1e-5 * (1 + Math.abs(v)))) first = Math.min(first, i);
        });
      }
      const checks = proofs.map((h, i) => h === out.proofs[i]);
      if (checks.includes(false) || Number.isFinite(first)) {
        const details = (await run(job, true)).details;
        for (const [j, actual] of [
          details.lines,
          details.observations,
          details.events,
        ].entries()) {
          const i = expected[j].findIndex((v, i) => v !== actual[i]);
          if (i >= 0) first = Math.min(first, i);
        }
        const i = Math.min(first, frames.length - 1, details.events.length - 1);
        save(stem + ".error.json", {
          job,
          first: i + 1,
          checks,
          expected: frames[i],
          before: details.lines[i],
          memory: details.memory[i],
          decision: details.events[i],
          obs: details.observations[i],
          q: out.measure[i].slice(2),
        });
        console.error("DIVERGENCE", stem, i + 1, checks);
      }
      const times = out.measure.map(([ms, plan], i) => [
        ms,
        plan,
        frames[i]?.[4][7] ?? 0,
        frames[i]?.[4][11] ?? 0,
      ]);
      save(stem + ".json", {
        ...job,
        source: ref.sha,
        checks,
        proofs: out.proofs,
        steps: out.measure.length,
        load: out.load,
        worst,
        first,
        times,
      });
    }
    const { times, ...row } = JSON.parse(read(path));
    assert.equal(row.source, ref.sha);
    reports[stem] = row;
    const stat = (stats[agent] ??= {
      games: 0,
      steps: 0,
      failed: 0,
      maxQ: 0,
      hot: [],
      search: [],
      states: [],
      extra: [],
    });
    stat.games++;
    stat.steps += row.steps;
    stat.failed += Number(
      row.checks.includes(false) ||
        row.first !== null ||
        row.steps !== ref.steps,
    );
    stat.maxQ = Math.max(stat.maxQ, row.worst);
    for (const [ms, plan, states, extra] of times.slice(1)) {
      stat.hot.push(ms);
      if (states + extra > 1) {
        stat.search.push(plan);
        stat.states.push(states);
        stat.extra.push(extra);
      }
    }
    console.log(
      Object.keys(reports).length,
      stem,
      row.steps,
      row.worst,
      row.checks,
    );
  }
  for (const s of Object.values(stats))
    for (const k of ["hot", "search", "states", "extra"]) {
      const values = s[k];
      s[k] = {
        n: values.length,
        median: percentile(values, 0.5),
        p95: percentile(values, 0.95),
        max: values.at(-1),
      };
    }
  const report = {
    browser: browser.version(),
    revision,
    stats,
    games: reports,
  };
  write(root + "checks/parity.json", JSON.stringify(report, null, 2));
  assert.equal(Object.keys(reports).length, 187);
  assert(Object.values(stats).every((t) => !t.failed));
  const verified = passed(stats, JSON.parse(read(root + "checks/cpu.json")));
  write(
    root + "checks/validated.json",
    JSON.stringify({ fingerprint: fingerprint(), verified, revision }, null, 2),
  );
  assert.equal(verified.length, 6);
} finally {
  await browser?.close();
  server.close();
}
