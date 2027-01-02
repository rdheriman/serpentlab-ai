import type { Level, Snapshot } from "./engine.ts";
export interface Asset {
  path: string;
  bytes: number;
  sha256: string;
}
export interface Model {
  model_id: string;
  episodes: number | null;
  milestone: number | null;
  transitions: number;
  standard: Asset;
  inspection: Asset | null;
  q_output: string;
}
export interface Catalogue {
  schema_version: number;
  input: { name: string; dtype: string; shape: number[] };
  policy: string;
  q_shape: number[];
  rules_version: string;
  observation_version: string;
  actions: string[];
  models: Record<string, Model>;
  aliases: { best: string; last: string; historical: string };
  data: Record<
    "training" | "validation" | "final" | "examples" | "prediction",
    string
  >;
}
export interface Frame {
  step: number;
  before: Snapshot;
  after: Snapshot;
  action: number;
  q_values: number[];
  safe_actions: number[];
}
export interface Example {
  model_id: string;
  difficulty: Level;
  seed: number;
  terminal?: Frame;
  frames?: Frame[];
  last_branch?: Frame;
}
export type Scene = "detour" | "avoidable" | "trapped";
export interface Examples {
  step_origin: number;
  rules_version: string;
  examples: Record<Scene, Example>;
}
export const assetUrl = (path: string) =>
  new URL("m03/" + path, document.baseURI);
const readings = new Map<string, unknown>();
export async function json<T>(path: string): Promise<T> {
  if (readings.has(path)) return readings.get(path) as T;
  const r = await fetch(assetUrl(path));
  if (!r.ok) throw Error("Données locales indisponibles.");
  const data: unknown = await r.json();
  if (["studio", "evolution"].includes(import.meta.env?.MODE))
    readings.set(path, data);
  return data as T;
}
export async function catalogue() {
  const c = await json<Catalogue>("catalogue.json");
  if (
    c.schema_version !== 1 ||
    c.rules_version !== "serpentlab-m01-m02a-v1" ||
    c.observation_version !== "m02a-57-v1" ||
    c.policy !== "first_argmax" ||
    c.input.name !== "obs" ||
    c.input.dtype !== "float32" ||
    c.input.shape.join() !== "1,57" ||
    c.q_shape.join() !== "1,3" ||
    !c.models[c.aliases.best] ||
    c.actions.join() !== "straight,left,right"
  )
    throw Error("Catalogue incompatible.");
  return c;
}
