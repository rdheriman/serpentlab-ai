import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { browserTest, capture } from "./server.mjs";

const published = (file) =>
  JSON.parse(readFileSync("../artifacts/m03/v1/" + file + ".json"));
const validation = published("validation");
const training = published("training").measurements;
const levels = ["0x1", "8x1", "4x3"];
const series = [
  levels.map((l) => validation.map((v) => [v.transitions, v.averages[l]])),
  levels.map((l) =>
    training
      .filter((t) => t.levels[l])
      .map((t) => [t.transitions, t.levels[l].mean_score]),
  ),
  [training.map((t) => [t.transitions, t.epsilon])],
  [training.map((t) => [t.transitions, t.loss])],
];
const marks = [
  validation.reduce((a, b) => (a.mean > b.mean ? a : b)),
  validation.at(-1),
];

// Run inside the page, after vertical scrolling. Check SVG coordinates against
// the published values independently of the chart layout implementation.
function inspectPlot(card, { expected, markers }) {
  const rect = (el) => el.getBoundingClientRect();
  const svg = card.querySelector("[data-plot] svg");
  const box = rect(svg),
    bounds = rect(card);
  const within = (r, b) =>
    r.left >= b.left - 0.1 &&
    r.top >= b.top - 0.1 &&
    r.right <= b.right + 0.1 &&
    r.bottom <= b.bottom + 0.1;
  const check = (ok, message) => {
    if (!ok) throw Error(card.querySelector("h2").innerText + " · " + message);
  };
  check(scrollY > 0 || bounds.top >= 0, "défilement");
  check(
    within(box, bounds) &&
      within(box, { top: 0, left: 0, bottom: innerHeight, right: innerWidth }),
    "tracé hors écran",
  );
  for (const el of [card, svg.parentElement, svg]) {
    check(
      el.scrollWidth <= el.clientWidth + 1 && el.scrollLeft === 0,
      "débordement interne",
    );
  }
  const labels = [...svg.querySelectorAll("text")];
  labels.forEach((el, i) => {
    check(within(rect(el), box), "libellé coupé " + el.textContent);
    check(
      parseFloat(getComputedStyle(el).fontSize) * svg.getScreenCTM().a >= 11.9,
      "police réduite",
    );
    for (const other of labels.slice(i + 1)) {
      const a = rect(el),
        b = rect(other);
      check(
        a.right <= b.left ||
          a.left >= b.right ||
          a.top >= b.bottom ||
          a.bottom <= b.top,
        "chevauchement " + el.textContent + " / " + other.textContent,
      );
    }
  });
  const xs = [...svg.querySelectorAll(".x-tick")],
    ys = [...svg.querySelectorAll(".y-tick")];
  const end = expected[0].at(-1)[0];
  check(
    xs.length >= 3 &&
      xs[0].textContent === "0" &&
      xs.at(-1).textContent === end.toLocaleString("fr-FR"),
    "graduations extrêmes",
  );
  const left = xs[0].x.baseVal[0].value,
    right = xs.at(-1).x.baseVal[0].value;
  const bottom = ys[0].previousElementSibling.getPointAtLength(0).y,
    top = ys.at(-1).previousElementSibling.getPointAtLength(0).y;
  const max = Number(ys.at(-1).textContent.replace(",", "."));
  const x = (t) => left + ((right - left) * t) / end;
  const lines = svg.querySelectorAll("polyline");
  check(lines.length === expected.length, "nombre de séries");
  lines.forEach((line, i) => {
    const points = line.points;
    check(points.length === expected[i].length, "nombre de points");
    expected[i].forEach(([t, value], j) => {
      const p = points[j],
        y = bottom - ((bottom - top) * value) / max;
      check(
        Math.abs(x(t) - p.x) < 0.001 && Math.abs(y - p.y) < 0.001,
        "point " + i + "/" + j + " à " + t,
      );
      if (j === 0 || j === points.length - 1) {
        const v = p.matrixTransform(line.getScreenCTM());
        check(
          within(
            { left: v.x - 3, right: v.x + 3, top: v.y - 3, bottom: v.y + 3 },
            box,
          ),
          "extrémité coupée " + t,
        );
      }
    });
  });
  const badges = svg.querySelectorAll(".marker");
  check(badges.length === markers.length, "nombre de repères");
  markers.forEach((m, i) => {
    const guide = badges[i].parentNode;
    check(
      Math.abs(guide.transform.baseVal[0].matrix.e - x(m.transitions)) < 0.001,
      "transition du repère",
    );
    check(within(rect(guide), box), "repère coupé");
    const legend = card.querySelectorAll(".milestones>div")[i].innerText;
    check(
      legend.includes("G" + m.milestone) &&
        legend.includes(m.transitions.toLocaleString("fr-FR")) &&
        legend.includes(m.mean.toFixed(2).replace(".", ",")),
      "légende du repère",
    );
  });
  return xs.length;
}

async function charts(page, width, height, theme) {
  // Resize without remounting the four charts, including portrait ↔ landscape.
  await page.setViewportSize({ width, height });
  await page.waitForFunction(() =>
    [...document.querySelectorAll("[data-plot]")].every(
      (el) =>
        el.querySelector("svg") &&
        Number(el.dataset.width) ===
          Math.floor(el.getBoundingClientRect().width),
    ),
  );
  const ticks = [];
  for (const [i, expected] of series.entries()) {
    const card = page.locator(".graph").nth(i);
    await card.evaluate((el) =>
      el.scrollIntoView({
        block: el.offsetHeight <= innerHeight ? "center" : "start",
      }),
    );
    ticks.push(
      await card.evaluate(inspectPlot, {
        expected,
        markers: i === 0 ? marks : [],
      }),
    );
    if (
      (width === 320 && theme === "sombre") ||
      (width === 390 && theme === "clair") ||
      (height < 400 && i === 0 && theme === "clair")
    )
      await capture(page, `graphique-${i + 1}-${width}x${height}-${theme}`);
  }
  console.log(
    theme,
    width,
    height,
    "4 graphiques vérifiés · graduations",
    ticks.join("/"),
  );
  return ticks[0];
}

function controls({ mobile, watch }) {
  const errors = [];
  if (
    document.documentElement.scrollWidth > innerWidth ||
    visualViewport.scale !== 1
  )
    errors.push("largeur ou zoom");
  const nodes = document.querySelectorAll(
    "nav button, #game button, #game select, #board,.stats,#brief,.next,.qrow",
  );
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    if (!r.height) continue;
    if (el.matches("button,select") && (r.height < 44 || r.width < 44))
      errors.push([el.outerHTML.slice(0, 50), r.width, r.height]);
    if (el.closest("aside") && (mobile || !el.matches(".next,.qrow"))) continue;
    if (
      r.top < 0 ||
      r.bottom > innerHeight ||
      r.left < 0 ||
      r.right > innerWidth
    )
      errors.push([el.outerHTML.slice(0, 50), r.toJSON()]);
  }
  if (watch && mobile) {
    const brief = document.querySelector("#brief").getBoundingClientRect();
    if (
      brief.top <
        document.querySelector(".playback").getBoundingClientRect().bottom ||
      brief.bottom >
        document.querySelector(".config").getBoundingClientRect().top
    )
      errors.push("ordre du résumé");
  }
  return errors;
}

await browserTest(async (browser, url) => {
  for (const mobile of [true, false]) {
    const sizes = mobile
      ? [
          [320, 568],
          [568, 320],
          [390, 844],
          [844, 390],
        ]
      : [
          [1280, 720],
          [1366, 768],
          [1440, 900],
        ];
    const page = await browser.newPage({
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: 1,
    });
    page.setDefaultTimeout(process.env.SERPENTLAB_PUBLIC ? 60000 : 6000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForSelector(".chosen");
    for (const theme of ["sombre", "clair"]) {
      if (theme === "clair") await page.click("#theme");
      assert.equal(
        await page.locator("html.light").count(),
        Number(theme === "clair"),
      );
      for (const view of ["watch", "human", "compare", "learning"]) {
        await page.click("nav [data-view=" + view + "]");
        if (view === "learning") {
          await page.waitForSelector(".graph circle");
          const ticks = [];
          for (const [w, h] of sizes)
            ticks.push(await charts(page, w, h, theme));
          if (mobile) {
            assert.ok(ticks[0] < ticks[1]);
            assert.equal(await charts(page, 320, 568, theme), ticks[0]);
          }
          for (const [i, n] of [validation.length, training.length].entries()) {
            const details = page.locator("#metrics details").nth(i);
            await details.locator("summary").press("Enter");
            assert.equal(await details.locator("tbody tr").count(), n);
            assert.ok(await details.locator("table").isVisible());
            await details.locator("summary").press("Space");
            assert.equal(await details.locator("table").isVisible(), false);
          }
          continue;
        }
        if (view === "watch") {
          await page.waitForSelector(".chosen");
          assert.equal(await page.textContent("#steps"), "173");
          assert.equal(await page.locator(".qrow").count(), 3);
          for (const selector of [".next", "#brief"]) {
            assert.equal(
              await page.textContent(selector + " small"),
              "Prochaine action · pas 174",
            );
            assert.equal(
              await page.textContent(selector + " h2"),
              "Tout droit vers l’ouest",
            );
          }
          assert.equal(await page.textContent("#brief b"), "G11000");
        }
        if (view === "compare") await page.waitForSelector("#agent0");
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          await page.evaluate(() => scrollTo(0, 0));
          const id = `${width}x${height}-${theme}`;
          if (view === "compare") {
            for (const final of [false, true]) {
              await page.locator(".protocol button").nth(Number(final)).click();
              await page.evaluate(() => scrollTo(0, 0));
              assert.ok(
                await page.evaluate(
                  () => document.documentElement.scrollWidth <= innerWidth,
                ),
              );
              assert.deepEqual(
                (await page.locator(".balanced b").allTextContents()).slice(
                  0,
                  2,
                ),
                final ? ["31,11", "29,33"] : ["31,99", "30,14"],
              );
              assert.match(
                await page.innerText(".comparison"),
                final ? /300 parties par agent/ : /90 parties par modèle/,
              );
              assert.equal(
                await page.locator(".difference").count(),
                Number(final),
              );
              if (final)
                assert.match(
                  await page.innerText(".difference"),
                  /1,78 pomme en faveur de G11000/,
                );
              if (
                (width === 390 && theme === "clair") ||
                (width === 320 && theme === "sombre") ||
                (width === 1280 && theme === "clair")
              )
                await capture(page, (final ? "test-" : "validation-") + id);
            }
          } else {
            assert.deepEqual(
              await page.evaluate(controls, {
                watch: view === "watch",
                mobile,
              }),
              [],
              view + " " + id,
            );
            if (view === "watch" && (!mobile || theme === "clair"))
              await capture(page, "observer-" + id);
          }
        }
        console.log(
          theme,
          view,
          sizes.map(([w, h]) => w + "×" + h).join(" "),
          "OK",
        );
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});
