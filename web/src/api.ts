import { encode } from "./engine.ts";
import type { Catalogue } from "./data.ts";
import type { Lab } from "./game.ts";
import { $, actions, fmt, icon, signed } from "./ui.ts";

interface PublicConfig {
  api?: string;
  repository?: string;
  pipeline?: string;
}

const config = (globalThis as typeof globalThis & { SERPENTLAB?: PublicConfig })
  .SERPENTLAB;
function publicUrl(value?: string) {
  if (!value || !URL.canParse(value)) return "";
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    return "";
  return url.href.replace(/\/+$/, "");
}
const base = publicUrl(
  config?.api ||
    import.meta.env.VITE_API_URL ||
    (import.meta.env.DEV ? "http://127.0.0.1:8000" : ""),
);
interface ResponseData {
  model_id: string;
  rules_version: string;
  observation_version: string;
  sha256: string;
  action: number;
  q_values: number[];
}

export function links() {
  const box = $("links");
  const link = (text: string, url: string) => {
    if (!/^https?:\/\//i.test(url)) return;
    const a = document.createElement("a");
    a.href = url;
    a.textContent = text;
    a.rel = "noopener noreferrer";
    a.target = "_blank";
    box.append(a);
  };
  if (base) link("Documentation API", base + "/docs");
  link(
    "Dépôt",
    publicUrl(config?.repository || import.meta.env.VITE_REPOSITORY_URL),
  );
  link(
    "Pipeline",
    publicUrl(config?.pipeline || import.meta.env.VITE_PIPELINE_URL),
  );
  box.insertAdjacentHTML(
    "beforeend",
    `<details><summary>Pipeline local</summary><p>DVC prépare le plan et exécute le pilote de 100 épisodes. Le suivi MLflow reste sur le poste. Le site lit les exports M03 vérifiés à la compilation. La CI vérifie le paquet Web et l’image de l’API.</p></details><button class="flat" id="phases">Voir le pipeline d’entraînement</button>`,
  );
}

export class Verification {
  private revision = -1;
  private pending?: AbortController;
  private lab: Lab;
  private button: HTMLButtonElement;
  private output: HTMLElement;
  constructor(lab: Lab) {
    this.lab = lab;
    $("api").innerHTML =
      `<button class="flat" id="verify">${icon("CodeXml")} Vérifier avec l’API</button><div id="result" role="status"></div>`;
    this.output = $("result");
    this.button = $<HTMLButtonElement>("verify");
  }
  render(data?: Catalogue) {
    const l = this.lab;
    if (!base) {
      this.button.disabled = true;
      this.output.textContent =
        "Vérification indisponible · API non configurée. L’IA fonctionne dans le navigateur.";
      return;
    }
    if (this.revision !== l.revision || l.playing) {
      this.revision = l.revision;
      this.pending?.abort();
      this.pending = undefined;
      this.output.replaceChildren();
    }
    this.button.disabled =
      l.playing || l.busy || !data || !l.prediction || !!this.pending;
    this.button.onclick = () => {
      if (data) void this.check(data);
    };
  }
  private async check(c: Catalogue) {
    const l = this.lab,
      p = l.prediction,
      m = l.model;
    if (l.view !== "watch" || l.busy || l.playing || !p || !m || this.pending)
      return;
    const request = new AbortController(),
      version = l.revision;
    const body = JSON.stringify({
      model_id: m.model_id,
      observation: Array.from(encode(l.watch.state)),
    });
    const current = () =>
      version === l.revision && !l.playing && request === this.pending;
    this.pending = request;
    this.button.disabled = true;
    const timer = setTimeout(() => request.abort(), 4000);
    const started = performance.now();
    const latency = () => fmt(performance.now() - started) + " ms";
    this.output.textContent = "Vérification en cours…";
    try {
      const r = await fetch(base + "/predict", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: request.signal,
      });
      if (!current()) return;
      if (!r.ok) {
        this.output.textContent = `Erreur API · HTTP ${r.status} · ${latency()}`;
        return;
      }
      const a: ResponseData = await r.json();
      if (!current()) return;
      const duration = latency();
      if (
        a.model_id !== m.model_id ||
        a.sha256 !== m.standard.sha256 ||
        a.rules_version !== c.rules_version ||
        a.observation_version !== c.observation_version
      ) {
        this.output.innerHTML = `<p class="risk">Version ou modèle incompatible · ${duration}. Comparaison suspendue.</p>
        <details><summary>Identifiants, versions et empreintes</summary></details>`;
        for (const [title, model, rules, obs, hash] of [
          [
            "Attendu",
            m.model_id,
            c.rules_version,
            c.observation_version,
            m.standard.sha256,
          ],
          [
            "Reçu",
            a.model_id,
            a.rules_version,
            a.observation_version,
            a.sha256,
          ],
        ]) {
          const line = document.createElement("div");
          line.textContent = `${title} · ${model} · ${rules} · ${obs}`;
          line.append(fingerprint(hash));
          this.output.querySelector("details")!.append(line);
        }
        return;
      }
      if (
        !Array.isArray(a.q_values) ||
        a.q_values.length !== 3 ||
        !a.q_values.every(Number.isFinite) ||
        ![0, 1, 2].includes(a.action)
      ) {
        this.output.textContent = "Réponse API invalide · " + duration;
        return;
      }
      const agree =
        a.action === p.action &&
        p.q.every(
          (q, i) =>
            Math.abs(q - a.q_values[i]) <= 1e-5 * (1 + Math.abs(a.q_values[i])),
        );
      const max = Math.max(...p.q.map((q, i) => Math.abs(q - a.q_values[i])));
      const choice =
        p.action === a.action
          ? actions[p.action]
          : `Navigateur · ${actions[p.action]} / API · ${actions[a.action]}`;
      this.output.innerHTML = `<p class="${agree ? "ok" : "risk"}">${agree ? "Accord" : a.action === p.action ? "Désaccord sur les Q" : "Désaccord"} · ${choice} · ${duration}</p>
 <details><summary>Valeurs Q, versions et empreinte</summary>
 <small>Modèle · ${m.model_id}<br>Règles · ${c.rules_version}<br>Observation · ${c.observation_version}</small>
 <table><thead><tr><th>Action</th><th>Navigateur</th><th>API</th></tr></thead>
 <tbody>${actions.map((action, i) => `<tr><td>${action}</td><td>${signed(p.q[i], 6)}</td><td>${signed(a.q_values[i], 6)}</td></tr>`).join("")}
 <tr><td>Choix</td><td>${actions[p.action]}</td><td>${actions[a.action]}</td></tr></tbody></table>
 <small>Écart Q maximal · ${max.toExponential(2)}<br>SHA-256</small></details>`;
      this.output
        .querySelector("details")!
        .append(fingerprint(m.standard.sha256));
    } catch {
      if (current())
        this.output.textContent = request.signal.aborted
          ? "Délai dépassé après 4 s. L’API peut être en cours de démarrage. Réessayez en pause."
          : "API indisponible. Le jeu reste disponible. Réessayez en pause.";
    } finally {
      clearTimeout(timer);
      if (current()) {
        this.pending = undefined;
        this.button.disabled = false;
        this.output.scrollIntoView({ block: "nearest" });
      }
    }
  }
}

function fingerprint(hash: string) {
  const code = document.createElement("code");
  for (const group of String(hash).match(/.{1,16}/g) ?? []) {
    const span = document.createElement("span");
    span.textContent = group;
    code.append(span);
  }
  return code;
}
