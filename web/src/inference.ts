import { assetUrl, type Model } from "./data.ts";
import { argmax } from "./engine.ts";
import type { InferenceSession } from "onnxruntime-web/wasm";
export { catalogue } from "./data.ts";

export interface Prediction {
  q: number[];
  action: number;
  layers?: number[][];
}
const cache = new Map<string, Promise<InferenceSession>>();
async function open(model: Model, inspect: boolean) {
  const file = inspect ? model.inspection : model.standard;
  if (!file) throw Error("Activations indisponibles pour ce modèle.");
  let loading = cache.get(file.sha256);
  if (!loading) {
    loading = (async () => {
      const ort = await import("onnxruntime-web/wasm");
      const { default: wasmUrl } =
        await import("onnxruntime-web/ort-wasm-simd-threaded.wasm?url");
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = {
        wasm: new URL(wasmUrl, document.baseURI).href,
      };
      const r = await fetch(assetUrl(file.path));
      if (!r.ok) throw Error("Modèle inaccessible.");
      const bytes = await r.arrayBuffer();
      if (bytes.byteLength !== file.bytes) throw Error("Modèle incomplet.");
      if (crypto.subtle) {
        const hash = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
          (n) => n.toString(16).padStart(2, "0"),
        ).join("");
        if (hash !== file.sha256)
          throw Error("Empreinte du modèle incorrecte.");
      }
      return ort.InferenceSession.create(bytes, {
        executionProviders: ["wasm"],
      });
    })();
    cache.set(file.sha256, loading);
    loading.catch(() => cache.delete(file.sha256));
  }
  return loading;
}
export async function predict(
  model: Model,
  obs: Float32Array,
  inspect = false,
): Promise<Prediction> {
  if (
    obs.length !== 57 ||
    !obs.every((x) => Number.isFinite(x) && Math.abs(x) <= 1)
  )
    throw Error("Observation invalide.");
  const session = await open(model, inspect);
  const { Tensor } = await import("onnxruntime-web/wasm");
  const out = await session.run({ obs: new Tensor("float32", obs, [1, 57]) });
  const get = (key: string, width: number) => {
    const t = out[key];
    if (
      !t ||
      t.type !== "float32" ||
      t.dims.join() !== "1," + width ||
      !(t.data instanceof Float32Array) ||
      !t.data.every(Number.isFinite)
    )
      throw Error("Sortie invalide.");
    return Array.from(t.data);
  };
  const q = get(model.q_output, 3);
  return {
    q,
    action: argmax(q),
    layers: inspect ? [get("relu_1", 128), get("relu_2", 128)] : undefined,
  };
}
