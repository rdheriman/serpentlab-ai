import assert from "node:assert/strict";
import { createServer } from "vite";
import { chromium } from "playwright";
const server = await createServer({
  server: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "chromium", headless: true });
  const url = server.resolvedUrls.local[0];
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector(".chosen", { timeout: 20000 });
  assert.equal(await page.textContent("#steps"), "173");
  assert.deepEqual(errors, []);
  console.log("Démarrage Vite et ONNX local OK");
} finally {
  await browser?.close();
  await server.close();
}
