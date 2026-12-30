// Offline rendering and layout checks only. No HTTP or preview server.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const archive = resolve("../runs/m07"),
  out = resolve("../runs/m07bis"),
  previews = join(out, "controles");
const check = process.argv[2],
  verify = Boolean(check);
const delivery = verify ? resolve(check) : join(out, "delivery");
const path = pathToFileURL;

async function checkSheet(page) {
  const links = await page
    .locator("a[href]")
    .evaluateAll((anchors) =>
      anchors.map((a) => [a.textContent.trim(), a.getAttribute("href")]),
    );
  assert.deepEqual(links.slice(0, 2), [
    ["Voir l’architecture", "01-architecture.png"],
    ["Voir les six jobs", "02-actions-13.png"],
  ]);
  const local = links
    .map(([, url]) => url)
    .filter((url) => !url.startsWith("https://"));
  const files = (await readFile(join(delivery, "SHA256SUMS"), "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => line.slice(66))
    .filter((name) => name !== "index.html");
  assert.deepEqual(local.sort(), [...files, "SHA256SUMS"].sort());
  assert.deepEqual(
    await readFile(join(delivery, "02-actions-13.png")),
    await readFile(join(archive, "delivery/02-actions-13.png")),
  );
  assert.deepEqual(
    await readFile(join(delivery, "01-architecture.png")),
    await readFile(join(out, "architecture.png")),
  );
  console.log(local.length, "liens relatifs et deux figures vérifiés");
}

async function printSheet(page) {
  // Local file URLs would reveal the absolute workstation path in PDF annotations.
  await page.locator("a").evaluateAll((links) => {
    for (const link of links)
      if (link.protocol === "file:") link.removeAttribute("href");
  });
  const pdf = join(out, "fiche-A4.pdf");
  await page.pdf({
    path: pdf,
    format: "A4",
    preferCSSPageSize: true,
    printBackground: true,
  });
  const info = execFileSync("pdfinfo", [pdf], { encoding: "utf8" });
  assert.match(info, /^Pages:\s+1$/m);
  assert.match(info, /^Page size:.*\(A4\)$/m);
  assert.doesNotMatch(
    execFileSync("pdfinfo", ["-url", pdf], { encoding: "utf8" }),
    /file:|\/home\/|\/tmp\//,
  );
  execFileSync("pdftoppm", [
    "-singlefile",
    "-scale-to",
    "1200",
    "-png",
    pdf,
    join(previews, "fiche-A4"),
  ]);
  console.log("Fiche imprimée sur une page A4");
}
await mkdir(previews, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: "chromium" });
try {
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 2560, height: 1440 },
  });
  const traffic = [];
  page.on("request", (r) => {
    if (/^https?:/.test(r.url())) traffic.push(true);
  });
  page.on("pageerror", () => traffic.push(true));
  if (!verify) {
    const svg = await readFile(resolve("../docs/architecture.svg"), "utf8");
    await page.setContent(
      "<!doctype html><style>body{margin:0}svg{display:block}</style>" + svg,
    );
    await page.evaluate(() => document.fonts.ready);
    const overflow = await page.evaluate(() =>
      Array.from(document.querySelectorAll("svg>g>text.body tspan"))
        .filter((s) => s.getBBox().x + s.getBBox().width > 355)
        .map((e) => e.textContent),
    );
    assert.deepEqual(overflow, []);
    assert.equal(await page.locator("svg>g>text.head").count(), 6);
    await page.screenshot({ path: join(out, "architecture.png") });
    await page.setViewportSize({ width: 1280, height: 720 });
    const png = await readFile(join(out, "architecture.png"));
    await page.setContent(
      '<!doctype html><body style="margin:0"><img style="display:block;width:1280px" src="data:image/png;base64,' +
        png.toString("base64") +
        '">',
    );
    await page.locator("img").evaluate((i) => i.decode());
    const size = await page
      .locator("img")
      .evaluate((i) => [i.naturalWidth, i.naturalHeight]);
    assert.deepEqual(size, [2560, 1440]);
    await page.screenshot({ path: join(previews, "architecture-720.png") });
    console.log("Architecture 2560 × 1440 et 1280 × 720");
  }
  const docs = verify
    ? ["index.html", "annexes/supervision.html"]
    : ["rapport.html", "public/rapport.html"];
  for (const file of docs) {
    const target = join(verify ? delivery : archive, file);
    const report = file !== "index.html";
    await page.goto(path(target).href);
    if (report) {
      const data = JSON.parse(
        await readFile(target.replace(".html", ".json"), "utf8"),
      );
      assert.equal(await page.locator("article").count(), data.checks.length);
      assert.equal(await page.locator("header .tag").innerText(), data.verdict);
    } else await checkSheet(page);
    for (const href of await page
      .locator("a[href]")
      .evaluateAll((links) => links.map((l) => l.href))) {
      if (href.startsWith("file:")) {
        const name = await realpath(fileURLToPath(href));
        assert.ok(!relative(await realpath(delivery), name).startsWith(".."));
      } else assert.ok(href.startsWith("https://"));
    }
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [1280, 720],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      const failed = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            "body,main,header,nav,article,section,aside,dl,table,td,dd,a,small",
          ),
        )
          .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1)
          .map((e) => e.tagName),
      );
      assert.deepEqual(failed, [], file + " " + width + " débordement");
      if (!report && width === 1280) {
        const [a, b] = await page
          .locator(".figures a")
          .evaluateAll((links) =>
            links.map((link) => link.getBoundingClientRect().toJSON()),
          );
        assert.ok(a.top === b.top && a.right <= b.left && b.right <= width);
      }
      if (width === 320 || width === 1280) {
        const key = file.replaceAll("/", "-").replace(".html", "");
        await page.screenshot({
          path: join(previews, key + "-" + width + ".png"),
          fullPage: !report,
        });
      }
    }
    if (!report) await printSheet(page);
    console.log(file, "hors ligne · 320, 390, 1280, 1440");
  }
  assert.deepEqual(traffic, []);
} finally {
  await browser.close();
}
