// One explicit public check. No local server, account, service worker or deployment.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { browserTest } from "./server.mjs";
import { encode, standard } from "../src/engine.ts";

const [out, mode] = process.argv.slice(2);
const origin = process.env.SERPENTLAB_PUBLIC;
assert.equal(origin, "https://rdherimanana-serpentlab-ai.static.hf.space");
const api = "https://serpentlab-api-91vi.onrender.com";
const endpoint = api + "/predict";
const hub = "https://huggingface.co/spaces/rdherimanana/serpentlab-ai";
const fixture = (name) =>
  JSON.parse(readFileSync("../artifacts/m03/v1/" + name + ".json"));
const cat = fixture("catalogue"),
  detour = fixture("examples").examples.detour;
const frozen = detour.frames[0],
  second = fixture("prediction");
assert.deepEqual(
  [detour.seed, detour.difficulty, frozen.step, second.seed, second.step],
  [20000, "8x1", 174, 20000, 748],
);
const observation = Array.from(
  encode({ ...standard, ...frozen.before, steps: 173 }),
);
const best = cat.aliases.best;
const proof = {};
const screenshot = (page, name) =>
  page.screenshot({ path: join(out, name + ".png"), animations: "disabled" });
async function visit(page, url) {
  page.setDefaultTimeout(75000);
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  assert.equal(response.status(), 200);
}
async function scene(frame) {
  await frame.locator("#steps").filter({ hasText: /^173$/ }).waitFor();
  await frame.locator(".chosen").waitFor();
  assert.equal(await frame.locator("#status").textContent(), "En pause");
  assert.equal(await frame.locator("#model").inputValue(), best);
  assert.equal(
    await frame.locator(".next small").textContent(),
    "Prochaine action · pas 174",
  );
  assert.equal(
    await frame.locator(".next h2").textContent(),
    "Tout droit vers l’ouest",
  );
}
function fields(result) {
  const {
    model_id,
    rules_version,
    observation_version,
    sha256,
    action,
    q_values,
  } = result;
  return {
    model_id,
    rules_version,
    observation_version,
    sha256,
    action,
    q_values,
  };
}
async function verify(page) {
  const response = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url() === endpoint,
  );
  await page.locator("#verify:enabled").click();
  const r = await response;
  assert.equal(r.status(), 200);
  assert.equal(await r.headerValue("access-control-allow-origin"), origin);
  const req = r.request().postDataJSON();
  assert.deepEqual(Object.keys(req).sort(), ["model_id", "observation"]);
  assert.equal(req.model_id, best);
  assert.equal(req.observation.length, 57);
  const answer = fields(await r.json());
  await page
    .locator("#result")
    .filter({ hasText: /Accord|Désaccord|incompatible|invalide/ })
    .waitFor();
  assert.match(await page.locator("#result").innerText(), /^Accord/);
  return { req, answer };
}

async function parity(page, answer) {
  // Reuse the real button response for the first pair. Sequential, never timed.
  return page.evaluate(
    async ({ cat, first, second, endpoint, answer }) => {
      const { predict } = await import("./inference.js");
      const groups = [];
      for (const obs of [first, second]) {
        const group = [];
        for (const [id, model] of Object.entries(cat.models)) {
          const web = await predict(model, new Float32Array(obs));
          let render = answer;
          if (obs !== first || id !== cat.aliases.best) {
            const r = await fetch(endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ model_id: id, observation: obs }),
              signal: AbortSignal.timeout(15000),
            });
            if (r.status !== 200) throw Error("HTTP");
            render = await r.json();
          }
          const {
            model_id,
            rules_version,
            observation_version,
            sha256,
            action,
            q_values,
          } = render;
          group.push({
            id,
            web: { action: web.action, q: web.q },
            render: {
              model_id,
              rules_version,
              observation_version,
              sha256,
              action,
              q_values,
            },
          });
        }
        groups.push(group);
      }
      return groups;
    },
    { cat, first: observation, second: second.observation, endpoint, answer },
  );
}

async function check(browser) {
  const embedded = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await visit(embedded, hub);
  const frame = embedded.frameLocator('iframe[src^="' + origin + '"]').first();
  await scene(frame);
  assert.equal(
    await frame.locator("body").evaluate(() => location.origin),
    origin,
  );
  await screenshot(embedded, "space");
  proof.embedded = true;
  await embedded.close();

  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    hasTouch: true,
  });
  let calls = 0;
  page.on("request", (r) => {
    if (r.url() === endpoint && r.method() === "POST") calls++;
  });
  const modelResponse = page.waitForResponse(
    (r) => {
      let req = r.request();
      while (req.redirectedFrom()) req = req.redirectedFrom();
      return (
        r.ok() && new URL(req.url()).pathname === "/m03/models/best-11000.onnx"
      );
    },
    { timeout: 90000 },
  );
  await visit(page, origin + "/");
  await scene(page);
  const hash = createHash("sha256")
    .update(await (await modelResponse).body())
    .digest("hex");
  assert.equal(hash, cat.models[best].standard.sha256);
  assert.equal(calls, 0);
  await screenshot(page, "detour");
  proof.direct = true;
  const touch = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await visit(touch, origin + "/");
  await scene(touch);
  for (const [name, selector] of [
    ["compare", "#agent0"],
    ["learning", ".graph circle"],
    ["human", "#steps"],
  ]) {
    await touch.locator("nav [data-view=" + name + "]").tap();
    await touch.waitForSelector(selector);
  }
  await touch.keyboard.press("ArrowUp");
  await touch.waitForFunction(
    () => Number(document.querySelector("#steps").textContent) > 0,
  );
  await touch.locator("[data-cmd=toggle]").tap();
  await touch.close();
  proof.controls = true;
  if (mode !== "api") return;

  const { req, answer } = await verify(page);
  assert.deepEqual(req.observation, observation);
  assert.equal(answer.action, frozen.action);
  assert.equal(answer.action, 0);
  assert.equal(calls, 1);
  await screenshot(page, "accord");
  proof.decision = true;
  proof.observation = observation;
  proof.groups = await parity(page, answer);
  assert.equal(calls, 20);
  await page.route(endpoint, (route) => route.abort("connectionrefused"));
  await page.locator("#verify:enabled").click();
  await page
    .locator("#result")
    .filter({ hasText: "API indisponible" })
    .waitFor();
  await screenshot(page, "panne-locale");
  await page.locator("[data-cmd=toggle]").click();
  await page.waitForFunction(
    () => Number(document.querySelector("#steps").textContent) >= 180,
  );
  await page.locator("[data-cmd=toggle]").click();
  assert.equal(await page.locator("#status").textContent(), "En pause");
  assert.equal(calls, 21);
  await page.unroute(endpoint);
  await verify(page);
  assert.equal(calls, 22);
  await screenshot(page, "reprise");
  proof.recovery = true;
  const docs = await browser.newPage({
    viewport: { width: 1366, height: 850 },
  });
  await visit(docs, api + "/docs");
  await docs.locator(".opblock-post").filter({ hasText: "/predict" }).waitFor();
  await screenshot(docs, "swagger");
  proof.swagger = true;
}
try {
  await browserTest(check);
} catch (error) {
  // Never forward an exception, request URL, header or response body.
  proof.error = error.name === "TimeoutError" ? "timeout" : "failure";
}
console.log(JSON.stringify(proof));
