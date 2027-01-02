import type { Agent, Profile } from "../live/model.ts";
import { levels, type Level } from "../engine.ts";
import { label, pick } from "../ui.ts";
import { raw, assisted, witness } from "../replay-data.ts";

interface Source {
  available: Agent[];
  agents: Partial<Record<Agent, Profile>>;
  legacy: { model_id: string; milestone: number | null; transitions: number }[];
  best: string;
  verified: Agent[];
  summaries: Record<"learning" | "results", string>;
}
declare const STUDIO_INDEX: Source;
export const catalog = STUDIO_INDEX;
export const ids = Object.keys(catalog.agents) as Agent[];
export const title: Record<Agent, string> = {
  G11000: "V1 · G11000",
  [raw]: "T4 · Réseau seul",
  [assisted]: "T4 · Assisté par Q07",
  "T5-42-125024-A0": "T5 · Réseau seul · 42",
  "T5-43-125024-D0": "T5 · Planification D0 · 43",
  A6: "A6 · Planificateur",
};
export const short: Record<Agent, string> = {
  G11000: "G11000",
  [raw]: "T4 brut",
  [assisted]: "T4 + Q07",
  "T5-42-125024-A0": "T5 brut · 42",
  "T5-43-125024-D0": "T5 + D0 · 43",
  A6: "A6",
};
export const sceneNames = {
  detour: "Détour",
  poursuite: "Poursuite",
  ouverture: "Ouverture",
  witness: "Témoin G11000",
};
export type Scene = keyof typeof sceneNames;
export type Mode = "solo" | "race" | "replay";
export interface Setup {
  players: Agent[];
  level: Level;
  seed: number;
}
export const maps = {
  levels,
  seeds: Array.from({ length: 50 }, (_, i) => 40000 + i),
};
export const defaults = (race: boolean): Setup => ({
  players: race ? [raw, assisted] : [assisted],
  level: "8x1",
  seed: 40010,
});
export const option = (value: string | number, name: string | number) =>
  `<option value="${value}">${name}</option>`;
export function playerSelect(second: boolean, legacy: boolean) {
  const list = (
    [
      assisted,
      raw,
      ...ids.filter((a) => a !== raw && a !== assisted),
    ] as Agent[]
  ).filter((id) => ids.includes(id));
  const more = legacy
    ? `<optgroup label="Générations V1 · historique">${catalog.legacy
        .filter((m) => m.model_id !== catalog.best)
        .sort((a, b) => (a.milestone ?? Infinity) - (b.milestone ?? Infinity))
        .map((m) =>
          option(
            m.model_id,
            m.milestone === null
              ? "Référence · 24 000"
              : "V1 · G" + m.milestone,
          ),
        )
        .join("")}</optgroup>`
    : "";
  return pick(
    second ? "sl-b" : "sl-a",
    second ? "Agent B" : "Agent A",
    list.map((id) => option(id, title[id])).join("") + more,
  );
}
export function identity(id: Agent) {
  const p = catalog.agents[id];
  if (!p) return "Ressource indisponible";
  if (!p.encoder) return "Géométrie · sans réseau ni Q";
  return (
    (p.encoder === "v1" ? "57" : "72") +
    " entrées · " +
    (id.startsWith("T5") ? "initialisation " + id.split("-")[1] + " · " : "") +
    (p.policy === "A0" ? "réseau seul" : p.policy + " avec mémoire")
  );
}
export function notice(players: Agent[]) {
  const [a, b] = players;
  if (!b) return identity(a);
  if (catalog.agents[a]?.model === catalog.agents[b]?.model)
    return "Mêmes poids · stratégies distinctes";
  if (a.startsWith("T5") && b.startsWith("T5"))
    return "Initialisations 42 et 43 · poids différents";
  return "Même départ · tirages indépendants";
}
export const fields =
  () => `<label>Difficulté${pick("sl-level", "Difficulté", levels.map((l) => option(l, label[l])).join(""))}</label>
<label>Graine${pick("sl-seed", "Graine de développement", maps.seeds.map((n) => option(n, n)).join(""))}</label>`;
export { raw, assisted, witness };
