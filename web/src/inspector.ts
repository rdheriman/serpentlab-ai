import { encode, step, facing, type State } from "./engine.ts";
import { predict, type Prediction } from "./inference.ts";
import { type Catalogue, type Model } from "./data.ts";
import {
  $,
  actions,
  describeAction,
  short,
  dir,
  arrow,
  icon,
  turn,
  signed,
  fmt,
  pick,
  options,
  reasons,
} from "./ui.ts";
import type { Lab } from "./game.ts";
import type { Panel } from "./layout.ts";

function qbars(p: Prediction) {
  const digits = new Set(p.q.map((q) => signed(q))).size === 3 ? 3 : 6;
  const min = Math.min(...p.q, 0),
    max = Math.max(...p.q, 0),
    span = max - min || 1;
  return `<div class="qbars">${p.q
    .map(
      (q, i) => `<div class="qrow ${i === p.action ? "chosen" : ""}">
 <span>${icon(turn[i])} ${actions[i]}</span>
 <div class="rail" style="--zero:${(-100 * min) / span}%"><i style="left:${((Math.min(0, q) - min) * 100) / span}%;width:${(Math.abs(q) * 100) / span}%"></i></div>
 <b class="${digits === 6 ? "precise" : ""}">${signed(q, digits)}</b></div>`,
    )
    .join("")}</div>`;
}
function actionHeader(s: State, p: Prediction) {
  return `<div class="direction">${icon(arrow[facing(s.direction, p.action)])}</div><div>
 <small>Prochaine action · pas ${fmt(s.steps + 1)}</small><h2>${describeAction(s.direction, p.action)}</h2></div>`;
}
function decision(lab: Lab, s: State, p: Prediction) {
  const next = step(s, p.action);
  const isRisk = next.end_reason && next.end_reason !== "win";
  const demo = lab.watch.scene;
  const comment =
    demo === "detour" && s.steps >= 173 && s.steps <= 176
      ? "La cible est derrière un obstacle. Suivez les pas 174 à 177 pour observer le détour."
      : demo === "trapped" && s.steps === 159
        ? "Les trois actions conduisent à une collision. Revenez deux pas en arrière pour retrouver une bifurcation."
        : demo === "avoidable" && s.steps === 747
          ? "Un virage à gauche éviterait le choc immédiat. L’IA choisit pourtant la droite."
          : "Les valeurs Q estiment la somme des récompenses futures actualisées. L’IA choisit le maximum, même négatif.";
  return `<div class="next">${actionHeader(s, p)}
 <div class="compass">${icon("Compass")} Cap <strong>${dir[s.direction]}</strong></div></div>
 <div class="qtitle"><span>Valeurs Q</span><small>${icon("Check")} Maximum</small></div>
 ${qbars(p)}
 <div class="safety ${isRisk ? "risk" : ""}">${icon(isRisk ? "TriangleAlert" : "ShieldCheck")} ${next.end_reason ? reasons[next.end_reason] : next.score > s.score ? "Cible collectée au prochain pas" : "Aucun danger immédiat"}</div>
 <div class="note">${icon("Lightbulb")}<span>${comment}</span></div>
 <details><summary>Comprendre les valeurs Q</summary><p>Le maximum prédit le retour futur actualisé le plus élevé. Les barres partent de zéro, vers la gauche pour une valeur négative. Le moteur vérifie le danger sur un pas, sans corriger l’action choisie.</p></details>`;
}
function vision(s: State) {
  const obs = encode(s);
  return `<h3>Vision locale · 7 × 7</h3><div class="eyes"><div class="sight">${Array.from(obs.slice(0, 49), (v, i) => `<span title="Entrée ${i + 1}" class="v${v}">${v === 1 ? "+1" : v === -1 ? "−1" : "0"}</span>`).join("")}</div>
 <div><strong>49 cases</strong><p>Nord en haut<br>−1 · Bloquée<br>0 · Libre<br>+1 · Cible</p><small>La tête est au centre. La queue est encodée comme bloquée.</small></div></div>
 <h3>8 entrées globales</h3><div class="features">${[...dir, "Écart X", "Écart Y", "Longueur", "Inactivité"].map((n, i) => `<div>${n}<b>${i < 4 ? obs[49 + i] : signed(obs[49 + i], 4)}</b></div>`).join("")}</div>
 <p>Les écarts normalisés situent la cible même hors du champ de vision.</p>`;
}
function network(p: Prediction) {
  return `<h3>Activations mesurées · ReLU</h3>${p
    .layers!.map((values, i) => {
      const peak = Math.max(...values);
      return `<div class="layer-label">Couche ${i + 1} · 128 neurones <small>Max. ${fmt(peak, 3)}</small></div><div class="neurons">${values.map((v, k) => `<i title="${k + 1} · ${fmt(v, 5)}" style="opacity:${0.1 + (0.9 * v) / (peak || 1)}"></i>`).join("")}</div>`;
    })
    .join("")}
 <small>L’intensité est relative au maximum de chaque couche.</small><h3>3 sorties</h3>${qbars(p)}`;
}
export class Inspector {
  panel: Panel = "decision";
  other = "";
  data?: Catalogue;
  private sequence = 0;
  private lab: Lab;
  constructor(lab: Lab) {
    this.lab = lab;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.sequence++;
      else if (lab.view === "watch") void this.render();
    });
    $("inspector").addEventListener("click", (event) => {
      const b = (event.target as Element).closest("button");
      if (b?.dataset.panel) {
        this.panel = b.dataset.panel as Panel;
        this.lab.notify();
      }
      if (b?.id === "seek") void this.seek();
    });
    $("analysis").addEventListener("change", (e) => {
      if ((e.target as Element).id === "other-model") {
        this.other = $<HTMLSelectElement>("other-model").value;
        this.lab.notify();
      }
    });
  }
  private async seek() {
    const l = this.lab,
      model = this.data?.models[this.other];
    if (!model || l.playing || l.busy || !l.prediction || !l.model) return;
    const key = ++this.sequence,
      token = l.revision,
      s = l.watch.state;
    const path: number[] = [];
    const current = () =>
      key === this.sequence && token === l.revision && !document.hidden;
    $("seek").textContent = "Recherche…";
    try {
      let state = s;
      // Look ahead on immutable states. Commit only the active model's prefix.
      while (!state.end_reason && current()) {
        const x = encode(state);
        const primary = await predict(l.model, x),
          secondary = await predict(model, x);
        if (!current()) return;
        if (path.length > 0 && primary.action !== secondary.action) {
          for (const a of path) l.watch.advance(a);
          l.revision++;
          l.prediction = primary;
          l.notify();
          return;
        }
        path.push(primary.action);
        state = step(state, primary.action);
        if (path.length % 20 === 0)
          await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (current()) $("seek").textContent = "Aucun désaccord avant la fin";
    } catch {
      if (current()) $("seek").textContent = "Modèle indisponible";
    }
  }
  async render() {
    const l = this.lab,
      p = l.prediction,
      m = l.model,
      box = $("analysis"),
      key = ++this.sequence;
    if (l.view !== "watch") return;
    const s = l.watch.state;
    const pending = l.busy && !l.playing;
    const message = s.end_reason
      ? reasons[s.end_reason]
      : l.error ||
        (pending ? "Chargement de la décision…" : "Calcul de la décision…");
    const brief = $("brief");
    if (p && m && !pending && !s.end_reason)
      brief.innerHTML = actionHeader(s, p) + `<b>${short(m)}</b>`;
    else brief.textContent = message;
    document
      .querySelectorAll<HTMLElement>("[data-panel]")
      .forEach((b) =>
        b.setAttribute("aria-pressed", String(b.dataset.panel === this.panel)),
      );
    if (this.panel === "vision") {
      box.innerHTML = vision(s);
      return;
    }
    if (s.end_reason || pending || !p || !m || !this.data) {
      box.textContent = s.end_reason
        ? `${message}. Revenez en arrière pour examiner la dernière décision.`
        : message;
      return;
    }
    if (this.panel === "decision") {
      const expanded = box.querySelector("details")?.open;
      box.innerHTML = decision(l, s, p);
      if (expanded) box.querySelector("details")!.open = true;
      return;
    }
    if (this.panel === "network" && !m.inspection) {
      box.textContent =
        "Le modèle historique expose uniquement les valeurs Q. Choisissez un modèle de la campagne pour voir ses activations.";
      return;
    }
    const x = encode(s);
    box.textContent = "Calcul…";
    try {
      if (this.panel === "network") {
        const extra = await predict(m, x, true);
        if (key !== this.sequence) return;
        if (
          extra.action !== p.action ||
          extra.q.some(
            (q, i) => Math.abs(q - p.q[i]) > 1e-5 + 1e-5 * Math.abs(p.q[i]),
          )
        )
          throw Error("Inspection incohérente");
        box.innerHTML = network(extra);
      } else {
        if (!this.other || this.other === m.model_id)
          this.other =
            m.model_id === this.data.aliases.historical
              ? this.data.aliases.best
              : this.data.aliases.historical;
        const other: Model = this.data.models[this.other];
        const second = await predict(other, x);
        if (key !== this.sequence) return;
        box.innerHTML = `<label for="other-model">Modèle témoin · mêmes 57 entrées</label>${pick("other-model", "Modèle témoin", options(this.data))}
    <div class="duel"><div><h3>Pilote · ${actions[p.action]}</h3>${qbars(p)}</div><div><h3>Témoin · ${actions[second.action]}</h3>${qbars(second)}</div></div>
    <p>${p.action === second.action ? "Même choix." : "Désaccord sur ce pas."} Seul le pilote dirige le serpent.</p>
    <button class="flat" id="seek" ${l.playing || l.busy ? "disabled" : ""}>${icon("Search")} Chercher le prochain désaccord</button>`;
        const selector = $<HTMLSelectElement>("other-model");
        selector.value = this.other;
        for (const o of selector.options) o.disabled = o.value === m.model_id;
      }
    } catch {
      if (key === this.sequence)
        box.textContent =
          "Analyse indisponible. La politique principale reste active.";
    }
  }
}
