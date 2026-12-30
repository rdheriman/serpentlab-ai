import { writeFileSync } from "node:fs";
import { encode, start, step } from "../src/engine.ts";
import { execFileSync } from "node:child_process";
import { browserTest } from "./server.mjs";
import assert from "node:assert/strict";
const data = JSON.parse(
  execFileSync("../.venv/bin/python", ["scripts/expected.py"], {
    maxBuffer: 60 * 1024 * 1024,
  }),
);
let state;
for (const [i, { difficulty, seed, ...snapshot }] of data.snapshots.entries()) {
  if (snapshot.steps === 0) state = start(difficulty, seed);
  const { width, height, moves, end_reason, ...actual } = state;
  assert.deepEqual(actual, snapshot);
  assert.deepEqual(encode(state), new Float32Array(data.inputs[33 + i]));
  state = step(state, (seed + snapshot.steps) % 3);
}
console.log(
  data.snapshots.length,
  "états M01 et observations de validation identiques",
);
await browserTest(async (browser, url) => {
  const page = await browser.newPage();
  const outside = [];
  page.on("request", (r) => {
    if (/^https?:/.test(r.url()) && !r.url().startsWith(url))
      outside.push(r.url());
  });
  await page.route(url, (route) =>
    route.fulfill({ contentType: "text/html", body: "<body></body>" }),
  );
  await page.goto(url);
  const all = [];
  for (const [id, expected] of Object.entries(data.expected)) {
    const result = await page.evaluate(
      async ({ url, id, expected, inputs }) => {
        const { predict, catalogue } = await import(url + "inference.js");
        const model = (await catalogue()).models[id];
        const report = {
          id,
          count: expected.length,
          maxQ: 0,
          maxInspect: 0,
          maxRelu1: 0,
          maxRelu2: 0,
          outside: 0,
          different: 0,
          near: 0,
          minMargin: Infinity,
        };
        const compare = (a, b, key) => {
          if (a.length !== b.length) throw Error("shape");
          for (let i = 0; i < a.length; i++) {
            const diff = Math.abs(a[i] - b[i]);
            report[key] = Math.max(report[key], diff);
            if (diff > 1e-5 + 1e-5 * Math.abs(b[i])) report.outside++;
          }
        };
        for (const [i, target] of expected.entries()) {
          const x = new Float32Array(inputs[i]);
          const normal = await predict(model, x);
          const sorted = target.q.toSorted((a, b) => b - a);
          const margin = sorted[0] - sorted[1];
          if (margin <= 1e-5) report.near++;
          report.minMargin = Math.min(report.minMargin, margin);
          compare(normal.q, target.q, "maxQ");
          if (normal.action !== target.action) report.different++;
          if (target.inspection) {
            const extra = await predict(model, x, true);
            compare(extra.q, target.inspection[0], "maxInspect");
            compare(extra.q, normal.q, "maxInspect");
            compare(extra.layers[0], target.inspection[1], "maxRelu1");
            compare(extra.layers[1], target.inspection[2], "maxRelu2");
            if (extra.action !== target.action) report.different++;
          }
        }
        return report;
      },
      { url, id, expected, inputs: data.inputs },
    );
    console.log(JSON.stringify(result));
    all.push(result);
  }
  assert.equal(all.length, 10);
  assert.equal(
    all.reduce((sum, r) => sum + r.count, 0),
    6396,
  );
  assert.equal(
    all
      .filter((r) => r.id !== "historical-24000")
      .reduce((sum, r) => sum + r.count, 0),
    6363,
  );
  assert.deepEqual(outside, []);
  if (process.env.SERPENTLAB_SITE)
    writeFileSync("../runs/m05/parity.json", JSON.stringify(all, null, 2));
  assert(all.every((r) => r.different === 0 && r.outside === 0));
});
