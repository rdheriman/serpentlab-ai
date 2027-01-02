import type { Studio } from "../studio/studio.ts";
import { catalog } from "../studio/catalog.ts";
import { signature } from "../live/model.ts";
import { Check, observation, request } from "./contract.ts";
import { story } from "./source.ts";
import { $, fmt, describeAction } from "../ui.ts";

export function inspect(studio: Studio) {
  const guide = $("sl-guide");
  guide.insertAdjacentHTML(
    "beforeend",
    `<details id="ev-vector"><summary>Observation du plateau actif</summary><div id="ev-inputs"></div></details>`,
  );
  const details = $<HTMLDetailsElement>("ev-vector");
  const config = (
    globalThis as typeof globalThis & { SERPENTLAB?: { apiV2?: string } }
  ).SERPENTLAB?.apiV2;
  const endpoint =
    location.origin === "https://rdherimanana-serpentlab-ai.static.hf.space" &&
    config === "https://serpentlab-api-91vi.onrender.com/v2/decide"
      ? config
      : "";
  if (endpoint)
    details.insertAdjacentHTML(
      "beforeend",
      '<button class="primary" id="ev-verify">Contrôler le coup V2</button><p role="status" id="ev-verdict"></p>',
    );
  if (endpoint) $("ev-inputs").before($("ev-verify"), $("ev-verdict"));
  const check = new Check();
  let revision = 0;
  const update = () => {
    const t = studio.timeline,
      f = t.frames[t.side],
      agent = t.setup.players[t.side],
      encoder = catalog.agents[agent]?.encoder;
    revision++;
    check.cancel();
    if (!details.open) return;
    const root = $("ev-inputs");
    if (endpoint) {
      $("ev-verdict").textContent = "";
      $<HTMLButtonElement>("ev-verify").disabled = false;
      $("ev-verify").hidden =
        !f?.decision || studio.playing || t.mode === "replay";
    }
    if (!f || studio.playing || !f.decision || !encoder) {
      root.textContent = !encoder
        ? "Ce planificateur n’utilise aucun réseau."
        : studio.playing
          ? "Mettez en pause pour examiner les entrées."
          : "Aucune décision à examiner.";
      return;
    }
    const { schema, planes, labels, vector } = observation(f.state, encoder);
    root.innerHTML = `<p>${agent} · ${vector.length} entrées · ${schema.width} × ${schema.height}</p>${planes.map(({ name, rows }) => `<table><caption>${name}</caption><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table>`).join("")}<p>${schema.legend}</p><div>${labels.map((n, i) => `<span>${n} <b>${fmt(vector[i + 49], 4)}</b></span>`).join("")}</div>`;
  };
  const previous = studio.onTimeline;
  studio.onTimeline = (t, playing) => {
    previous?.(t, playing);
    update();
  };
  details.ontoggle = update;
  if (!endpoint) return;
  const messages = {
    agree: "Accord",
    disagree: "Désaccord",
    stale: "Réponse périmée",
    timeout: "Délai dépassé",
    unavailable: "Contrôle indisponible",
  };
  $("ev-verify").onclick = async () => {
    const t = studio.timeline,
      frame = t.frames[t.side],
      agent = t.setup.players[t.side];
    if (
      !details.open ||
      !frame?.decision ||
      t.mode === "replay" ||
      !studio.inspectingAllowed
    )
      return;
    const current = ++revision;
    check.cancel();
    const valid = () =>
      current === revision &&
      studio.inspectingAllowed &&
      studio.timeline === t &&
      t.frames[t.side] === frame &&
      details.open &&
      document.body.dataset.studio === "play";
    const result = $("ev-verdict");
    const button = $<HTMLButtonElement>("ev-verify");
    button.disabled = true;
    result.textContent = "Vérification…";
    try {
      const snapshot = await t.snapshot();
      if (!valid()) return;
      const body = request(
        {
          agent,
          version: signature,
          weights: story.profiles[agent].digest,
          step: frame.state.steps + 1,
          session: crypto.randomUUID(),
        },
        frame.state,
        snapshot.before,
        t.setup.level,
      );
      const start = performance.now();
      const verdict = await check.run(
        body,
        frame.decision.turn,
        async (body, signal) => {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal,
            redirect: "error",
            credentials: "omit",
          });
          if (!res.ok) throw Error();
          return res.json();
        },
        3000,
        snapshot,
      );
      if (valid()) {
        const d = snapshot.decision;
        const raw =
          d.raw === null
            ? "Sans réseau"
            : "Réseau · " + describeAction(frame.state.direction, d.raw);
        result.textContent =
          verdict === "agree"
            ? [
                messages.agree +
                  " · pas " +
                  body.step +
                  " · " +
                  Math.round(performance.now() - start) +
                  " ms",
                raw,
                agent + " · " + describeAction(frame.state.direction, d.turn),
                d.plan
                  ? "Plan de " +
                    d.plan.length +
                    " coup" +
                    (d.plan.length > 1 ? "s" : "")
                  : "",
              ]
                .filter(Boolean)
                .join("\n")
            : messages[verdict];
      }
    } catch {
      if (valid()) result.textContent = messages.unavailable;
    } finally {
      if (valid()) button.disabled = false;
    }
  };
}
