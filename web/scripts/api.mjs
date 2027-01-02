import { readFileSync, writeFileSync } from "node:fs";
import { encode, standard } from "../src/engine.ts";
import { browserTest, capture } from "./server.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

await browserTest(async (browser, url) => {
  const origin = new URL(url).origin;
  const live = !!process.env.SERPENTLAB_PUBLIC;
  const external = live
    ? process.env.API_ORIGIN
    : process.env.SERPENTLAB_TEST_API;
  if (live) assert.match(external, /^https:\/\/[a-z0-9-]+\.onrender\.com$/);
  if (process.env.SERPENTLAB_SITE)
    assert.ok(external, "Le paquet doit être testé avec Docker");
  const base = external || "http://127.0.0.1:8000";
  const service = external
    ? null
    : spawn(".venv/bin/python", ["-m", "serpentlab.api"], {
        cwd: "..",
        env: {
          ...process.env,
          SERPENTLAB_HOST: "127.0.0.1",
          SERPENTLAB_PORT: "8000",
          SERPENTLAB_ORIGINS: origin,
        },
        stdio: ["ignore", "ignore", "pipe"],
      });
  let log = "";
  service?.stderr.on("data", (s) => (log += s.toString()));
  const errors = [];
  try {
    if (service) {
      for (
        let i = 0;
        i < 100 &&
        !log.includes("Uvicorn running") &&
        service.exitCode === null;
        i++
      )
        await delay(100);
      assert.match(log, /Uvicorn running/, log);
    }
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    page.setDefaultTimeout(live ? 60000 : 6500);
    page.on("pageerror", (e) => errors.push(e.message));
    let requests = 0;
    const endpoint = base + "/predict";
    page.on("request", (r) => {
      if (r.url() === endpoint) requests++;
    });
    const result = () => page.locator("#result").innerText();
    const verify = async (s) => {
      await page.click("#verify");
      await page.waitForFunction(
        (s) => document.querySelector("#result").textContent.includes(s),
        s,
      );
    };
    if (!live)
      await page.addInitScript((api) => {
        globalThis.SERPENTLAB = { api };
      }, base);
    await page.goto(url, { waitUntil: "networkidle" });
    if (await page.locator("#sl-legacy").count())
      await page.click("#sl-legacy");
    await page.waitForSelector(".chosen");
    assert.equal(requests, 0);
    const release = (name) =>
      JSON.parse(readFileSync("../artifacts/m03/v1/" + name + ".json"));
    const c = release("catalogue");
    const frame = release("examples").examples.detour.frames[0];
    assert.equal(frame.step, 174);
    const observation = Array.from(
      encode({ ...standard, ...frame.before, steps: 173 }),
    );
    const comparisons = [];
    const compare = async (id) => {
      await page.waitForSelector("#verify:enabled");
      const received = page.waitForResponse(
        (r) => r.url() === endpoint && r.request().method() === "POST",
      );
      await verify("Accord");
      const sample = await received;
      assert.equal(sample.status(), 200);
      assert.deepEqual(sample.request().postDataJSON(), {
        model_id: id,
        observation,
      });
      const result = await sample.json(),
        model = c.models[id];
      assert.equal(result.model_id, id);
      assert.equal(result.rules_version, c.rules_version);
      assert.equal(result.observation_version, c.observation_version);
      assert.equal(result.sha256, model.standard.sha256);
      const browser = await page.evaluate(
        async ({ model, observation }) => {
          const { predict } = await import("./inference.js");
          return predict(model, new Float32Array(observation));
        },
        { model, observation },
      );
      assert.equal(result.action, browser.action);
      assert.equal(result.q_values.length, 3);
      const errors = result.q_values.map((q, i) => Math.abs(q - browser.q[i]));
      errors.forEach((e, i) =>
        assert.ok(e <= 1e-5 * (1 + Math.abs(result.q_values[i]))),
      );
      comparisons.push({ id, action: result.action, errors });
      return result;
    };
    assert.equal(await page.textContent(".next h2"), "Tout droit vers l’ouest");
    assert.equal(
      await page.textContent(".next small"),
      "Prochaine action · pas 174",
    );
    const a = await compare("best-11000");
    assert.equal(a.action, 0);
    console.log("Décision 174", await result());
    assert.match(await result(), /Accord · Tout droit · [\d\s]+ ms/);
    const details = page.locator("#result summary");
    assert.equal(await page.locator("#result table").isVisible(), false);
    await capture(page, "api");
    await details.focus();
    await page.keyboard.press("Space");
    await page.waitForSelector("#result table");
    assert.equal(await page.textContent("#result code"), a.sha256);
    assert.equal(await page.textContent("#status"), "En pause");
    for (const width of [1280, 320, 390]) {
      await page.setViewportSize({
        width,
        height: width === 320 ? 568 : width === 390 ? 844 : 900,
      });
      await page
        .locator("#result")
        .evaluate((el) => el.scrollIntoView({ block: "end" }));
      assert.ok(
        await page.locator("#result").evaluate((el) => {
          const groups = [...el.querySelectorAll("code span")];
          return (
            el.scrollWidth <= el.clientWidth &&
            groups.length === 4 &&
            groups.every(
              (g) =>
                g.textContent.length === 16 &&
                g.getClientRects().length === 1 &&
                g.offsetHeight <= 21,
            )
          );
        }),
      );
      await capture(page, "api-details" + width);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await details.press("Enter");
    assert.equal(await page.locator("#result table").isVisible(), false);
    const ids = await page
      .locator("#model option")
      .evaluateAll((list) => list.map((o) => o.value));
    assert.equal(ids.length, 10);
    for (const id of ids) {
      if (id === a.model_id) continue;
      await page.selectOption("#model", id);
      await compare(id);
      assert.equal(await page.locator("#steps").textContent(), "173");
      console.log(id, (await result()).split("\n")[0]);
    }
    assert.equal(requests, 10);
    assert.equal(comparisons.length, 10);
    const report = {
      comparisons,
      step: 174,
      observation,
      maxQ: Math.max(...comparisons.flatMap((row) => row.errors)),
    };
    console.log("API / Chromium", JSON.stringify(report));
    if (live) {
      writeFileSync(
        "../runs/m06/api-browser.json",
        JSON.stringify(report, null, 2),
      );
      await page.selectOption("#model", a.model_id);
      await page.waitForSelector("#verify:enabled");
      await page.route(endpoint, (route) => route.abort("connectionrefused"));
      await verify("API indisponible");
      await page.click("[data-cmd=toggle]");
      await page.waitForFunction(
        () => Number(document.querySelector("#steps").textContent) >= 180,
      );
      await page.click("[data-cmd=toggle]");
      assert.equal(requests, 11);
      assert.deepEqual(errors, []);
      return;
    }
    if (external)
      writeFileSync(
        "../runs/m05/api-browser.json",
        JSON.stringify(report, null, 2),
      );
    await page.selectOption("#model", a.model_id);
    const mock = async (data, expected) => {
      await page.route(
        endpoint,
        (r) =>
          r.fulfill({
            json: data,
            headers: { "Access-Control-Allow-Origin": origin },
          }),
        { times: 1 },
      );
      await verify(expected);
      assert.ok((await result()).includes(expected));
      console.log("Simulation", expected, "OK");
    };
    await mock({ ...a, rules_version: "autre" }, "incompatible");
    await mock({ ...a, sha256: "autre" }, "incompatible");
    await mock({ ...a, action: (a.action + 1) % 3 }, "Désaccord");
    await mock({ ...a, q_values: [0, 0, 0] }, "Désaccord");
    await mock({ ...a, q_values: [] }, "invalide");
    await page.route(
      endpoint,
      async (r) => {
        await delay(4400);
        await r.abort().catch(() => {});
      },
      { times: 1 },
    );
    await verify("Délai dépassé");
    console.log("Simulation délai", await result());
    assert.equal(await page.textContent("#steps"), "173");
    await verify("Accord");
    assert.equal(await page.textContent("#steps"), "173");
    console.log("Nouvel essai réel en pause OK");
    await page.route(
      endpoint,
      async (r) => {
        await delay(400);
        await r
          .fulfill({
            json: a,
            headers: { "Access-Control-Allow-Origin": origin },
          })
          .catch(() => {});
      },
      { times: 1 },
    );
    await page.click("#verify");
    await page.click("[data-cmd=next]");
    await delay(550);
    assert.equal(await result(), "");
    if (service) {
      service.kill("SIGTERM");
      await once(service, "exit");
    } else
      await page.route(endpoint, (r) => r.abort("connectionrefused"), {
        times: 1,
      });
    await verify("API indisponible");
    console.log("Panne", await result());
    await page.context().setOffline(true);
    await page.click("[data-cmd=toggle]");
    await page.waitForFunction(
      () => Number(document.querySelector("#steps").textContent) >= 180,
    );
    await page.click("[data-cmd=toggle]");
    assert.equal(requests, 19);
    console.log(
      "Lecture hors ligne jusqu’au pas",
      await page.locator("#steps").textContent(),
    );
    await page.context().setOffline(false);
    await page.route("**/*.onnx", (r) => r.abort());
    await page.reload({ waitUntil: "networkidle" });
    if (await page.locator("#sl-legacy").count())
      await page.click("#sl-legacy");
    await page.waitForSelector("#feedback:not(:empty)");
    await page.click("nav [data-view=human]");
    await page.keyboard.press("ArrowUp");
    await page.waitForFunction(
      () => Number(document.querySelector("#steps").textContent) > 0,
    );
    await page.click("[data-cmd=toggle]");
    assert.deepEqual(errors, []);
    console.log("Erreur ONNX simulée, partie humaine au clavier OK");
  } finally {
    if (service && service.exitCode === null && service.signalCode === null) {
      service.kill("SIGTERM");
      await once(service, "exit");
    }
  }
});
