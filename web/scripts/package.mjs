import assert from "node:assert/strict";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname } from "node:path";

const site = "../runs/m05/site";
const entries = (await readFile("../artifacts/m03/v1.sha256", "utf8"))
  .trim()
  .split("\n");
assert.equal(entries.length, 25);
const models = new Map(
  entries.map((line) => {
    const [digest, name] = line.split("  ");
    return ["m03/" + name, digest];
  }),
);
const assets = await readdir("dist/assets");
assert.equal(assets.filter((n) => n.endsWith(".wasm")).length, 1);
const files = [
  "index.html",
  "serpentlab.svg",
  "config.js",
  "inference.js",
  ...models.keys(),
];
for (const name of assets) {
  assert.match(name, /^[\w.-]+\.(js|css|woff2|wasm)$/);
  files.push("assets/" + name);
}
await mkdir("../runs/m05", { recursive: true });
await mkdir(site);
for (const file of files) {
  const src = "dist/" + file,
    dst = site + "/" + file;
  const data = await readFile(src);
  if (models.has(file))
    assert.equal(
      createHash("sha256").update(data).digest("hex"),
      models.get(file),
    );
  if (file.endsWith(".js") || file.endsWith(".html"))
    assert.doesNotMatch(
      data.toString(),
      /https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/i,
    );
  await mkdir(dirname(dst), { recursive: true });
  await copyFile(src, dst);
}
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
console.log("Paquet statique", site, files.length + 2, "fichiers");
