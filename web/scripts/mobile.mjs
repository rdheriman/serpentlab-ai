import { browserTest, capture } from "./server.mjs";
import assert from "node:assert/strict";
const delayBackground = () =>
  new Promise((resolve) => setTimeout(resolve, 300));
await browserTest(async (browser, url) => {
  const context = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e);
  });
  const tap = (s) => page.locator(s).tap();
  const read = (id) => page.locator("#" + id).textContent();
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForSelector(".chosen");
  async function check(w, h, view) {
    await page.evaluate(() => scrollTo(0, 0));
    const issues = await page.evaluate(
      ({ w, h, view }) => {
        const issues = [];
        if (document.documentElement.scrollWidth > w)
          issues.push("overflow " + document.documentElement.scrollWidth);
        for (const b of document.querySelectorAll(
          "nav button,#board,.stats,.playback button,aside button,aside select",
        )) {
          const r = b.getBoundingClientRect();
          if (!r.height) continue;
          if (
            (r.width < 43.99 || r.height < 43.99) &&
            b.matches("button,select")
          )
            issues.push([b.outerHTML.slice(0, 45), r.width, r.height]);
          if (!b.closest("aside") && r.bottom > h + 0.1)
            issues.push([b.outerHTML.slice(0, 35), r.bottom]);
        }
        return issues;
      },
      { w, h, view },
    );
    console.log(w, h, view, issues);
    if ([320, 390, 568, 844].includes(w) && ["watch", "human"].includes(view))
      (await page.waitForTimeout(180), await capture(page, view + w + "x" + h));
    errors.push(...issues);
  }
  for (const [width, height] of [
    [320, 480],
    [480, 320],
    [390, 844],
    [844, 390],
    [320, 568],
    [568, 320],
    [360, 640],
    [375, 667],
    [667, 375],
    [412, 915],
    [768, 1024],
  ]) {
    await page.setViewportSize({ width, height });
    for (const view of ["watch", "human", "compare", "learning"]) {
      await tap("nav [data-view=" + view + "]");
      if (view === "compare") await page.waitForSelector("#agent0");
      if (view === "learning") await page.waitForSelector(".graph");
      await check(width, height, view);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await tap("nav [data-view=human]");
  await tap('[data-dir="3"]');
  await page.waitForTimeout(75);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForFunction(
    () => document.querySelector("#status").textContent === "En pause",
  );
  const steps = await read("steps");
  assert.ok(Number(steps) > 0);
  await page.waitForTimeout(240);
  assert.equal(await read("steps"), steps);
  await page.setViewportSize({ width: 390, height: 844 });
  const session = await page.context().newCDPSession(page);
  const send = (type, x, y) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y }],
    });
  const board = page.locator("#board"),
    rect = await board.boundingBox();
  const x = rect.x + 110,
    y = rect.y + 105;
  await send("touchStart", x, y);
  await send("touchMove", x + 45, y);
  await send("touchMove", x + 45, y + 100);
  await send("touchEnd");
  await page.waitForTimeout(220);
  assert.match(await board.getAttribute("aria-label"), /cap Est/);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  assert.equal(await read("status"), "En pause");
  await tap('[data-dir="2"]');
  await page.waitForTimeout(55);
  assert.match(await board.getAttribute("aria-label"), /cap Est/);
  await tap("nav [data-view=watch]");
  await tap("nav [data-view=human]");
  assert.equal(await read("status"), "En pause");
  await tap('[data-dir="3"]');
  await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  const other = await context.newPage();
  await other.bringToFront();
  await delayBackground();
  assert.equal(await page.evaluate(() => document.hasFocus()), false);
  assert.equal(await read("status"), "En pause");
  const resumed = await read("steps");
  await page.bringToFront();
  await delayBackground();
  assert.equal(await page.evaluate(() => document.hasFocus()), true);
  assert.equal(await read("status"), "En pause");
  assert.equal(await read("steps"), resumed);
  console.log("Arrière-plan et retour entre onglets Chromium OK");
  console.log(
    "Rotation, gestes rapides, demi-tour refusé, pause et reprise manuelle OK",
  );
  assert.deepEqual(errors, []);
});
