import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { agents } from "../src/live/model.ts";

export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
// A change to the numerical implementation or dependencies expires the local badge.
export function fingerprint() {
  const files = [
    "package-lock.json",
    "src/engine.ts",
    "tests/direct-worker.ts",
    "scripts/live-parity.mjs",
    ...[
      "grid",
      "memory",
      "model",
      "lookahead",
      "survival",
      "deadline",
      "session",
      "worker",
      "channel",
    ].map((f) => "src/live/" + f + ".ts"),
  ];
  return hash(files.map((f) => hash(readFileSync(f))).join(""));
}
export function passed(stats, cpu) {
  return agents.filter((id) => {
    const report = stats[id],
      count = id === "G11000" ? 31 : id.startsWith("T4") ? 33 : 30;
    if (!report || report.games !== count || report.failed !== 0) return false;
    return (
      id === "A6" ||
      (cpu[id]?.count === report.steps &&
        cpu[id].different === 0 &&
        cpu[id].outside === 0)
    );
  });
}
