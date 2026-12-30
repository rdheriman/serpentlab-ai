import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

// Only the public catalogue, its explicit dependencies and the CPU WASM runtime.
function assets() {
  const base = new URL("../artifacts/m03/v1/", import.meta.url);
  const files = new Map();
  const add = (path, sha) => {
    if (!/^(models\/[\w.-]+\.onnx|[\w-]+\.json)$/.test(path))
      throw Error("Invalid catalogue path");
    const body = readFileSync(new URL(path, base));
    if (sha && createHash("sha256").update(body).digest("hex") !== sha)
      throw Error(path + " checksum mismatch");
    files.set("m03/" + path, body);
    return body;
  };
  const catalogue = JSON.parse(add("catalogue.json"));
  for (const file of Object.values(catalogue.data)) add(file);
  for (const m of Object.values(catalogue.models))
    for (const item of [m.standard, m.inspection]) {
      if (item) add(item.path, item.sha256);
    }
  return files;
}
export default defineConfig({
  base: "./",
  server: {
    fs: { strict: true, allow: [fileURLToPath(new URL(".", import.meta.url))] },
  },
  plugins: [
    {
      name: "serpentlab-public",
      configureServer(server) {
        const files = assets();
        server.middlewares.use((req, res, next) => {
          const name = req.url.split("?")[0].slice(1);
          if (!files.has(name)) return next();
          res.setHeader(
            "Content-Type",
            name.endsWith("wasm")
              ? "application/wasm"
              : name.endsWith("json")
                ? "application/json"
                : "application/octet-stream",
          );
          res.end(files.get(name));
        });
      },
      generateBundle() {
        for (const [fileName, source] of assets())
          this.emitFile({ type: "asset", fileName, source });
      },
    },
  ],
  build: {
    rolldownOptions: {
      input: { app: "index.html", inference: "src/inference.ts" },
      preserveEntrySignatures: "strict",
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "inference"
            ? "inference.js"
            : "assets/[name]-[hash].js",
      },
    },
  },
});
