import { argmax } from "../engine.ts";
import { observe, type Encoder, type Grid, type PublicBoard } from "./grid.ts";

export const agents = [
  "G11000",
  "T4-42-250016-A0",
  "T4-42-250016-Q07",
  "T5-42-125024-A0",
  "T5-43-125024-D0",
  "A6",
] as const;
export type Agent = (typeof agents)[number];
export type Mode = "A0" | "Q07" | "D0" | "A6";
export interface Profile {
  model: string | null;
  encoder: Encoder | null;
  policy: Mode;
}
interface Model {
  path: string;
  sha256: string;
  bytes: number;
  width: number;
}
interface Catalogue {
  agents: Record<Agent, Profile>;
  models: Record<string, Model>;
}
export const signature =
  "60c7fa904e44b47f0176e61b6bfd25b18feb27d7416aa47faf5fe17e1494dc93";
export async function verified(path: string, sha: string) {
  const response = await fetch(new URL("/" + path, location.origin));
  if (!response.ok) throw Error("Ressource absente");
  const bytes = await response.arrayBuffer();
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
  if (digest !== sha) throw Error("Empreinte incorrecte");
  return bytes;
}
async function open(model: Model) {
  const ort = await import("onnxruntime-web/wasm");
  const { default: wasm } =
    await import("onnxruntime-web/ort-wasm-simd-threaded.wasm?url");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: new URL(wasm, location.origin + "/").href };
  const bytes = await verified(model.path, model.sha256);
  if (bytes.byteLength !== model.bytes) throw Error("Taille incorrecte");
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ["wasm"],
  });
  return async (obs: Float32Array) => {
    if (obs.length !== model.width) throw Error("Observation incompatible");
    const out = await session.run({
      obs: new ort.Tensor("float32", obs, [1, model.width]),
    });
    const q = out.q_values;
    if (
      q?.dims.join() !== "1,3" ||
      !(q.data instanceof Float32Array) ||
      !q.data.every(Number.isFinite)
    )
      throw Error("Q indisponibles");
    return Array.from(q.data);
  };
}
// Immutable assets are cached only inside this worker. Never cache game memory.
export class Models {
  private catalogue?: Catalogue;
  private networks = new Map<string, Awaited<ReturnType<typeof open>>>();
  async get(id: Agent) {
    this.catalogue ??= JSON.parse(
      new TextDecoder().decode(
        await verified("live/catalogue.json", signature),
      ),
    ) as Catalogue;
    const profile = this.catalogue.agents[id];
    if (!profile) throw Error("Agent inconnu");
    const { model, encoder, policy } = profile;
    if (!model || !encoder) {
      if (policy !== "A6") throw Error("Modèle absent");
      return { policy, run: async () => ({ obs: null, q: null, raw: null }) };
    }
    if (!this.networks.has(model))
      this.networks.set(model, await open(this.catalogue.models[model]));
    const infer = this.networks.get(model)!;
    return {
      policy,
      run: async (grid: Grid, v: PublicBoard) => {
        const obs = observe(encoder, grid, v),
          q = await infer(obs);
        return { obs, q, raw: argmax(q) };
      },
    };
  }
}
export type Predictor = Awaited<ReturnType<Models["get"]>>;
