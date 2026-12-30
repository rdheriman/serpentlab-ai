import { mkdir } from "node:fs/promises";
import { preview } from "vite";
import { chromium } from "playwright";
export async function browserTest(callback) {
  if (process.env.SERPENTLAB_PUBLIC) {
    const target = process.env.SERPENTLAB_PUBLIC;
    if (!/^https:\/\/[a-z0-9-]+\.static\.hf\.space$/.test(target))
      throw Error("Origine publique invalide");
    const browser = await chromium.launch({
      headless: true,
      channel: "chromium",
    });
    try {
      await callback(browser, target + "/");
    } finally {
      await browser.close();
    }
    return;
  }
  const outDir = process.env.SERPENTLAB_SITE;
  const integration = Boolean(process.env.SERPENTLAB_TEST_API);
  const server = await preview({
    ...(outDir ? { build: { outDir } } : {}),
    preview: {
      host: "127.0.0.1",
      port: integration ? 4173 : 0,
      strictPort: true,
      open: false,
    },
  });
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      channel: "chromium",
      args: ["--disable-dev-shm-usage"],
    });
    const url = "http://127.0.0.1:" + server.httpServer.address().port + "/";
    console.log("Chromium", browser.version());
    await callback(browser, url);
  } finally {
    await browser?.close();
    await server.close();
  }
}

export async function capture(page, name) {
  const folder = process.env.SERPENTLAB_PUBLIC
    ? "../runs/m06/captures/"
    : "../runs/m05/captures/";
  await mkdir(folder, { recursive: true });
  await page.screenshot({
    path: folder + name + ".png",
    fullPage: false,
    animations: "disabled",
  });
}
