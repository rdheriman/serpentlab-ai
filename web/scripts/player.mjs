// Exercise the actual transferred package without sending decisions to a server.
import assert from "node:assert/strict";
import { browserTest, capture } from "./server.mjs";

await browserTest(async (browser, url) => {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    hasTouch: true,
  });
  const failures = [];
  page.on("pageerror", (e) => failures.push(e.name));
  page.on("request", (r) => {
    if (r.method() === "POST") failures.push("unexpected POST");
  });
  page.setDefaultTimeout(45000);
  const ready = () => page.waitForSelector("#sl[data-ready=true]");
  await page.goto(url + "#evolution/961");
  await page.waitForSelector("#evolution[data-step='960'][data-status=paused]");
  await page.click("#ev-see");
  await capture(page, "detour");
  await page.click("#ev-close");
  await ready();
  assert.equal(await page.locator("#sl-a option").count(), 15);
  for (const mode of ["race", "solo"]) {
    await page.click("button[data-mode=" + mode + "]");
    await ready();
    await page.click("#sl-next");
    await page.waitForSelector("#sl-side0[data-steps='1']", {
      state: "attached",
    });
    if (mode === "race")
      await page.waitForSelector("#sl-side1[data-steps='1']", {
        state: "attached",
      });
    await capture(page, mode);
    await page.click("#sl-reset");
    await ready();
  }
  await page.setViewportSize({ width: 320, height: 568 });
  for (const view of ["compare", "learning", "human"]) {
    await page.tap("nav [data-view=" + view + "]");
    if (view === "compare") await page.waitForSelector("summary.sl-row");
    if (view === "learning") await page.waitForSelector("#sl-point-info");
    if (view === "human") {
      await page.tap("#ws-launch");
      await page.waitForSelector("#workshop[open]");
    }
    await capture(page, view + "-v2");
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  assert.deepEqual(failures, []);
  console.log("Direct, course, pas 961, résultats et atelier OK");
});
