import { browserTest, capture } from "./server.mjs";
import assert from "node:assert/strict";
async function checkFrame(browser, url) {
  // Reproduce the host resizing its frame while the initial scene is in flight.
  const host = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const pending = host.waitForRequest(url + "m03/examples.json");
  const resume = Promise.withResolvers();
  await host.route(url + "m03/examples.json", async (route) => {
    await resume.promise;
    await route.continue();
  });
  await host.route(url + "frame", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<iframe style="width:390px;height:800px" src="/"></iframe>',
    }),
  );
  await host.goto(url + "frame", { waitUntil: "domcontentloaded" });
  await pending;
  const frame = host.frameLocator("iframe");
  await frame.locator("#steps").evaluate((el) => {
    matchMedia("(orientation: portrait)").addEventListener(
      "change",
      () => (el.dataset.rotated = "yes"),
      { once: true },
    );
  });
  await host.locator("iframe").evaluate((el) => (el.style.width = "1200px"));
  await frame.locator("#steps[data-rotated=yes]").waitFor();
  resume.resolve();
  await frame.locator(".chosen").waitFor();
  assert.equal(await frame.locator("#steps").textContent(), "173");
  assert.equal(await frame.locator("#status").textContent(), "En pause");
  assert.equal(
    await frame.locator(".next h2").textContent(),
    "Tout droit vers l’ouest",
  );
  await host.close();
  console.log("Rotation pendant le chargement de l’iframe · pas 174 OK");
}
await browserTest(async (browser, url) => {
  await checkFrame(browser, url);
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  const external = [];
  page.on("request", (r) => {
    if (/^https?:/.test(r.url()) && !r.url().startsWith(url))
      external.push(r.url());
  });
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e);
  });
  const read = (id) => page.locator("#" + id).textContent();
  const click = (selector) => page.locator(selector).click();
  const cmd = (k) => click(".playback [data-cmd=" + k + "]");
  const shot = (n) => capture(page, n);
  const frameGame = () =>
    page.locator("#game").evaluate((el) => {
      window.scrollBy(0, el.getBoundingClientRect().top - 12);
    });
  const ready = async (n) => {
    await page.waitForSelector(".chosen");
    await page.waitForFunction(
      (n) => document.querySelector("#steps").textContent === String(n),
      n,
    );
    assert.equal(await read("steps"), String(n));
  };
  await page.goto(url, { waitUntil: "networkidle" });
  console.log("Start", await read("steps"), await read("analysis"));
  await ready(173);
  if (process.env.SERPENTLAB_SITE) {
    const config = await page.evaluate(() => globalThis.SERPENTLAB);
    assert.equal(await page.isDisabled("#verify"), !config.api);
    if (!config.api) assert.match(await read("result"), /API non configurée/);
    const links = await page
      .locator("#links a")
      .evaluateAll((nodes) => nodes.map((a) => a.href));
    assert.deepEqual(
      links,
      [
        config.api && config.api + "/docs",
        config.repository,
        config.pipeline,
      ].filter(Boolean),
    );
  }
  await shot("observer");
  for (const [width, height] of [
    [1280, 720],
    [1366, 768],
    [1024, 768],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    assert(
      await page.evaluate(
        () =>
          document.querySelector(".playback").getBoundingClientRect().bottom <=
            innerHeight && document.documentElement.scrollWidth <= innerWidth,
      ),
      width + "x" + height,
    );
  }
  await ready(173);
  assert.equal(await page.locator("#model").inputValue(), "best-11000");
  assert.equal(await read("status"), "En pause");
  assert.equal(await page.locator("#seed").inputValue(), "20000");
  const frame = await read("analysis");
  for (let i = 174; i <= 177; i++) {
    await cmd("next");
    await ready(i);
  }
  for (let i = 176; i >= 173; i--) {
    await cmd("back");
    await ready(i);
  }
  assert.equal(await read("analysis"), frame);
  await click("[data-panel=vision]");
  assert.equal(await page.locator(".sight span").count(), 49);
  assert.equal(await page.locator(".features b").count(), 8);
  await frameGame();
  await shot("vision");
  await click("[data-panel=network]");
  await page.waitForSelector(".neurons");
  assert.equal(await page.locator(".neurons i").count(), 256);
  await shot("reseau");
  await click("[data-panel=duel]");
  await page.waitForSelector("#seek");
  await click("#seek");
  await page.waitForFunction(
    () =>
      document
        .querySelector("#analysis p")
        ?.textContent.includes("Désaccord") &&
      document.querySelector("#steps").textContent !== "173",
  );
  await frameGame();
  await shot("duel");
  console.log("Prochain désaccord au pas", Number(await read("steps")) + 1);
  await click("[data-panel=decision]");
  for (const [example, n, seed] of [
    ["avoidable", 747, 20000],
    ["trapped", 159, 20001],
  ]) {
    await page.selectOption("#scene", example);
    await ready(n);
    assert.equal(await page.locator("#seed").inputValue(), String(seed));
    await page.waitForSelector(".risk");
    console.log(
      example,
      await read("steps"),
      await page.locator(".chosen").textContent(),
    );
    await cmd("next");
    await page.waitForSelector("#end");
    assert.equal(await read("steps"), String(n + 1));
    assert.ok((await read("analysis")).includes(await read("reason")));
    assert.ok((await read("brief")).includes(await read("reason")));
    assert.equal(await page.locator(".next").count(), 0);
    if (example === "avoidable") {
      await page.evaluate(() => scrollTo(0, 0));
      await shot("fin");
    }
    await cmd("back");
    await ready(n);
  }
  await page.selectOption("#scene", "detour");
  await ready(173);
  await page.selectOption("#model", "historical-24000");
  await ready(173);
  await click("[data-panel=network]");
  assert.match(await read("analysis"), /historique/);
  await click("[data-panel=decision]");
  page.once("dialog", (d) => d.accept());
  await cmd("replay");
  await ready(0);
  for (const rate of [2, 5, 10, 20, 50]) {
    await click('[data-speed="' + rate + '"]');
    const start = Number(await read("steps"));
    await cmd("toggle");
    await page.waitForTimeout(610);
    await cmd("toggle");
    const diff = Number(await read("steps")) - start;
    console.log(rate, "pas/s", diff, "pas en ~610 ms");
    assert.ok(diff > 0 && diff < rate + 4);
    assert.equal(await read("status"), "En pause");
  }
  const saved = await read("steps");
  await click("[data-view=human]");
  await page.keyboard.press("z");
  await page.waitForTimeout(100);
  await cmd("toggle");
  const human = await read("steps");
  assert.notEqual(human, "0");
  await click("[data-view=watch]");
  assert.equal(await read("steps"), saved);
  await click("[data-view=human]");
  assert.equal(await read("steps"), human);
  page.once("dialog", (d) => d.dismiss());
  await click("[data-cmd=other]");
  assert.equal(await read("steps"), human);
  page.once("dialog", (d) => d.accept());
  await click("[data-cmd=other]");
  assert.equal(await page.inputValue("#seed"), "43");
  await page.fill("#seed", "905");
  await click("#apply");
  assert.equal(await page.inputValue("#seed"), "905");
  await click('[data-level="4x3"]');
  assert.equal(
    await page.locator('[data-level="4x3"]').getAttribute("aria-pressed"),
    "true",
  );
  await click("[data-view=compare]");
  await page.waitForSelector("#agent2");
  const scores = () => page.locator(".balanced b").allTextContents();
  assert.deepEqual(await scores(), ["31,99", "30,14"]);
  assert.doesNotMatch(
    await read("metrics"),
    /Pas moyens|Historique|Aléatoire uniforme/,
  );
  await page.locator(".comparison summary").press("Space");
  assert.match(await page.innerText(".comparison"), /30 scénarios/);
  await page.selectOption("#agent2", "g0");
  assert.deepEqual(await scores(), ["31,99", "30,14", "0,02"]);
  await page.selectOption("#agent0", "g8000");
  assert.deepEqual(await scores(), ["29,78", "30,14", "0,02"]);
  assert.deepEqual(
    await page.locator(".bars span").allTextContents(),
    Array(3).fill(["G8000", "G12000", "G0"]).flat(),
  );
  assert.equal(await page.locator(".bars i").count(), 9);
  await click(".protocol button:last-child");
  assert.deepEqual(await scores(), ["31,11", "29,33", "9,28", "0,08"]);
  assert.equal(await page.locator(".choices").count(), 0);
  assert.equal(await page.locator(".bars i").count(), 12);
  assert.match(await read("metrics"), /33,70/);
  await shot("comparaison");
  await click(".protocol button:first-child");
  assert.deepEqual(await scores(), ["29,78", "30,14", "0,02"]);
  await page.selectOption("#agent2", "");
  assert.deepEqual(await scores(), ["29,78", "30,14"]);
  await click("#theme");
  await click("[data-view=learning]");
  await page.waitForSelector(".graph circle");
  assert.equal(await page.locator(".graph").count(), 4);
  assert.equal(await page.locator(".graph circle").count(), 48);
  await shot("apprentissage");
  await click("#about");
  await page.waitForSelector("dialog[open]");
  await page.keyboard.press("Escape");
  await click("#about");
  await click("#phases");
  await page.waitForSelector(".graph");
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log("Exemples, commandes, duels, statistiques et navigation OK");
});
