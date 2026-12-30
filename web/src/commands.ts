import { levels, type Level } from "./engine.ts";
import type { Lab, View } from "./game.ts";
import { inputs } from "./input.ts";

export function restart(lab: Lab, level: Level, seed: number) {
  const s = lab.game.state;
  lab.pause();
  if (
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 4294967295 ||
    !levels.includes(level)
  ) {
    lab.error = "Choisissez une graine entière de 0 à 4 294 967 295.";
    lab.notify();
    return;
  }
  if (
    s.steps &&
    !s.end_reason &&
    !confirm("Recommencer et perdre la progression de cette partie ?")
  ) {
    lab.notify();
    return;
  }
  lab.reset(level, seed);
}
export function commands(lab: Lab, canvas: HTMLCanvasElement) {
  inputs(lab, canvas);
  document.addEventListener("click", (event) => {
    const b = (event.target as Element).closest("button");
    if (!b) return;
    const { view, level, speed, cmd } = b.dataset,
      g = lab.game;
    if (view) lab.switchTo(view as View);
    if (level && level !== g.level) restart(lab, level as Level, g.seed);
    if (speed) {
      g.speed = Number(speed);
      lab.notify();
    }
    switch (cmd) {
      case "toggle":
        lab.toggle();
        break;
      case "next":
        if (!lab.playing) void lab.next();
        break;
      case "back":
        lab.back();
        break;
      case "replay":
        restart(lab, g.level, g.seed);
        break;
      case "other":
        restart(lab, g.level, (g.seed + 1) >>> 0);
        break;
    }
  });
}
