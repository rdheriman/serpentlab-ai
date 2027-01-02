// Build the qualified direct player from checked-in inputs only.
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { dirname } from "node:path";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { build } from "vite";
import config from "../vite.config.mjs";
import { indexHash, scenes } from "../src/replay-data.ts";
import { signature } from "../src/live/model.ts";
import { hash, fingerprint } from "./live-proof.mjs";

const directory = "../runs/m05";
const files = new Map();
const read = (f) => readFileSync(f, "utf8");
const inputs = "../resources/v2/";
const cataloguePath = inputs + "live/catalogue.json";
function include(name, path, digest) {
  if (existsSync(path)) {
    const bytes = readFileSync(path);
    if (hash(bytes) === digest) {
      files.set("/" + name, bytes);
      return JSON.parse(name.endsWith(".json") ? bytes : "true");
    }
  }
  console.warn("Ressource indisponible · " + name);
}
for (const line of read("../artifacts/m03/v1.sha256").trim().split("\n")) {
  const [digest, name] = line.split("  ");
  if (!/^(models\/[\w.-]+\.onnx|[\w-]+\.json)$/.test(name))
    throw Error("Ressource V1 inconnue");
  const data = include("m03/" + name, "../artifacts/m03/v1/" + name, digest);
  // The historical test publishes aggregates. Keep its seed range off this site.
  if (name === "final.json" && data) {
    const { agents, paired_best_minus_last, schema_version } = data;
    files.set(
      "/m03/final.json",
      Buffer.from(
        JSON.stringify({ agents, paired_best_minus_last, schema_version }),
      ),
    );
  }
}
const catalogue = include("live/catalogue.json", cataloguePath, signature);
for (const m of Object.values(catalogue?.models ?? {}))
  if (/^live\/[\w-]+\.onnx$/.test(m.path))
    include(m.path, inputs + m.path, m.sha256);
const replay = inputs + "replay/";
const index = include("replay/index.json", replay + "index.json", indexHash);
if (index)
  for (const key of scenes) {
    for (const [suffix, digest] of [
      [".json", index.scenes[key].game],
      [".inspect.json", index.scenes[key].inspection],
    ])
      include("replay/" + key + suffix, replay + key + suffix, digest);
  }
const receipt = JSON.parse(read(inputs + "validated.json"));
if (
  receipt.fingerprint !== fingerprint() ||
  receipt.verified.length !== 6 ||
  !Object.keys(catalogue.agents).every((id) => receipt.verified.includes(id)) ||
  new Set(receipt.verified).size !== 6
)
  throw Error("Requalify the numerical implementation");
const verified = receipt.verified;

for (const key of Object.keys(process.env))
  if (key.startsWith("VITE_")) delete process.env[key];
const resources = Object.fromEntries(
  ["learning", "results"].map((k) => [
    k,
    JSON.parse(read(inputs + "study/" + k + ".json")),
  ]),
);
const summaries = {};
for (const name of ["results", "learning"]) {
  const bytes = Buffer.from(JSON.stringify(resources[name]));
  files.set("/study/" + name + ".json", bytes);
  summaries[name] = hash(bytes);
}
const v1 = JSON.parse(files.get("/m03/catalogue.json") ?? "{}");
const available = Object.keys(catalogue?.agents ?? {}).filter((id) => {
  const name = catalogue.agents[id].model;
  return !name || files.has("/" + catalogue.models[name].path);
});
const indexData = {
  available,
  agents: catalogue?.agents ?? {},
  legacy: Object.values(v1.models ?? {}).map(
    ({ model_id, milestone, transitions }) => ({
      model_id,
      milestone,
      transitions,
    }),
  ),
  best: v1.aliases?.best,
  verified,
  summaries,
};
const story = (await import("./story.mjs")).assemble({
  files,
  catalogue,
  v1,
  index,
  resources,
  include,
});
const built = await build({
  mode: "evolution",
  base: "/",
  configFile: false,
  envDir: false,
  publicDir: false,
  logLevel: "warn",
  worker: { format: "es" },
  define: {
    ...(story ? { EVOLUTION: JSON.stringify(story) } : {}),
    STUDIO_INDEX: JSON.stringify(indexData),
  },
  build: { ...config.build, write: false },
});
for (const e of built.output) {
  if (
    !/^(index\.html|inference\.js|assets\/[\w.-]+\.(js|css|woff2|wasm))$/.test(
      e.fileName,
    )
  )
    throw Error("Fichier non admis · " + e.fileName);
  files.set(
    "/" + e.fileName,
    Buffer.from(e.type === "chunk" ? e.code : e.source),
  );
}
files.set("/config.js", readFileSync("public/config.js"));
files.set("/serpentlab.svg", readFileSync("public/serpentlab.svg"));
for (const name of readdirSync(inputs + "compat")) {
  if (!/^[\w.-]+\.(css|js)$/.test(name) || files.has("/assets/" + name))
    throw Error("Invalid previous asset");
  files.set("/assets/" + name, readFileSync(inputs + "compat/" + name));
}
const folder = directory + "/site";
mkdirSync(directory, { recursive: true });
mkdirSync(folder);
for (const [key, bytes] of files) {
  if (
    bytes.includes(process.cwd()) ||
    bytes.includes(process.env.HOME + "/") ||
    /https?:\/\/(localhost|127\.0\.0\.1)/i.test(bytes.toString("utf8"))
  )
    throw Error("Private reference in " + key);
  mkdirSync(dirname(folder + key), { recursive: true });
  writeFileSync(folder + key, bytes, { flag: "wx" });
}

const site = folder;
await copyFile("space.md", site + "/README.md");
const notices = [];
for (const pkg of [
  "lucide",
  "@fontsource-variable/manrope",
  "@fontsource-variable/space-grotesk",
  "onnxruntime-web",
]) {
  const path =
    pkg === "onnxruntime-web"
      ? "ONNX-LICENSE.txt"
      : "node_modules/" + pkg + "/LICENSE";
  notices.push(pkg + "\n" + (await readFile(path, "utf8")));
}
await writeFile(site + "/NOTICE.txt", notices.join("\n"));
