// Anonymous acceptance only. Never import a local preview server for this run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const {
  SPACE_ORIGIN: origin,
  HF_SPACE: id,
  API_ORIGIN: api,
  GITHUB_SHA: sha,
} = process.env;
assert.match(origin, /^https:\/\/[a-z0-9-]+\.static\.hf\.space$/);
assert.match(id, /^[a-z0-9_-]+\/serpentlab-ai$/i);
assert.match(sha, /^[a-f0-9]{40}$/);
const out = "../runs/m06";
await mkdir(out + "/captures", { recursive: true });
const browser = await chromium.launch({ channel: "chromium", headless: true });
try {
  const embedded = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await embedded.goto("https://huggingface.co/spaces/" + id, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  const frame = embedded.frameLocator('iframe[src^="' + origin + '"]').first();
  await frame.locator("#sl[data-ready=true]").waitFor({ timeout: 90000 });
  await frame.locator("#sl-legacy").click();
  await frame
    .locator("#steps")
    .filter({ hasText: /^173$/ })
    .waitFor({ timeout: 90000 });
  await frame.locator(".chosen").waitFor();
  assert.equal(await frame.locator("#steps").textContent(), "173");
  assert.equal(
    await frame.locator(".next h2").textContent(),
    "Tout droit vers l’ouest",
  );
  await embedded.screenshot({ path: out + "/captures/integre.png" });
  await embedded.close();

  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    hasTouch: true,
  });
  page.setDefaultTimeout(60000);
  const resources = new Set(),
    binaries = new Map(),
    failures = [];
  page.on("response", (r) => {
    // The Static host redirects large objects to a signed CDN URL.
    // Keep only the public path and validate the final response bytes.
    let request = r.request();
    while (request.redirectedFrom()) request = request.redirectedFrom();
    const url = new URL(request.url());
    if (url.origin !== origin) return;
    if ([301, 302, 303, 307, 308].includes(r.status())) return;
    if (!r.ok() || new URL(r.url()).protocol !== "https:") {
      failures.push(r.status());
      return;
    }
    resources.add(url.pathname);
    if (/\.(wasm|onnx)$/.test(url.pathname)) binaries.set(url.pathname, r);
  });
  page.on("pageerror", (e) => failures.push(e.name));
  const response = await page.goto(origin + "/", {
    waitUntil: "domcontentloaded",
  });
  assert.equal(response.status(), 200);
  await page.waitForSelector("#sl[data-ready=true]");
  await page.click("#sl-guide > summary");
  await page.click("#ev-vector > summary");
  const post = page.waitForResponse(
    (r) => r.url() === api + "/v2/decide" && r.request().method() === "POST",
  );
  await page.click("#ev-verify");
  assert.equal((await post).status(), 200);
  await page.waitForFunction(() =>
    document.querySelector("#ev-verdict").textContent.startsWith("Accord"),
  );
  await page.screenshot({ path: out + "/captures/accord-v2.png" });
  await page.click("#sl-legacy");
  await page.locator("#steps").filter({ hasText: /^173$/ }).waitFor();
  await page.locator(".chosen").waitFor();
  const release = await page.evaluate(
    async () => await (await fetch("./release.json")).json(),
  );
  assert.equal(release.commit, sha);
  assert.equal(release.space, id);
  assert.equal(release.origin, origin);
  assert.equal(release.config.api, api);
  assert.deepEqual(
    await page.evaluate(() => globalThis.SERPENTLAB),
    release.config,
  );
  assert.equal(await page.locator("#verify").isDisabled(), !api);
  if (!api)
    assert.match(
      await page.locator("#result").innerText(),
      /API non configurée/,
    );
  assert.ok([...resources].some((p) => p.endsWith(".wasm")));
  assert.ok(resources.has("/m03/models/best-11000.onnx"));
  const verified = {};
  for (const [path, response] of binaries) {
    const hash = createHash("sha256")
      .update(await response.body())
      .digest("hex");
    assert.equal(hash, release.files[path.slice(1)], path);
    verified[path] = hash;
  }
  assert.equal(await page.locator("#steps").textContent(), "173");
  await page.screenshot({ path: out + "/captures/direct.png" });
  await page.locator("nav [data-view=human]").tap();
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(
    () => Number(document.querySelector("#steps").textContent) > 0,
  );
  await page.locator("[data-cmd=toggle]").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("nav [data-view=compare]").tap();
  await page.locator("summary.sl-row").first().waitFor();
  assert.deepEqual(failures, []);
  await writeFile(
    out + "/resources.json",
    JSON.stringify(
      {
        sha,
        resources: [...resources],
        verified,
        browser: browser.version(),
        embedded: true,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
if (api) {
  process.env.SERPENTLAB_PUBLIC = origin;
  await import("./api.mjs");
  const result = JSON.parse(await readFile(out + "/api-browser.json", "utf8"));
  console.log("Public API", result.comparisons.length, "maxQ", result.maxQ);
}
