import type { Lab } from "./game.ts";

export function inputs(lab: Lab, board: HTMLCanvasElement) {
  const direction = (d: number) => {
    if (lab.view !== "human" || lab.human.state.end_reason) return;
    board.focus({ preventScroll: true });
    lab.human.queue(d);
    if (!lab.playing) lab.toggle();
  };
  const keys: Record<string, number> = {
    arrowright: 0,
    d: 0,
    arrowdown: 1,
    s: 1,
    arrowleft: 2,
    q: 2,
    arrowup: 3,
    z: 3,
  };
  document.addEventListener("keydown", (e) => {
    if (
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      document.querySelector("dialog[open]")
    )
      return;
    const d = keys[e.key.toLowerCase()];
    if (d !== undefined && lab.view === "human") {
      e.preventDefault();
      if (!e.repeat) direction(d);
    }
    if (e.code === "Space" && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      if (!e.repeat) lab.toggle();
    }
  });
  let touch: { x: number; y: number; id: number } | undefined;
  board.addEventListener("pointerdown", (e) => {
    if (lab.view !== "human" || !e.isPrimary) return;
    board.setPointerCapture(e.pointerId);
    touch = { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  board.addEventListener("pointermove", (e) => {
    if (!touch || touch.id !== e.pointerId) return;
    const x = e.clientX - touch.x,
      y = e.clientY - touch.y;
    if (Math.max(Math.abs(x), Math.abs(y)) < 14) return;
    touch = undefined;
    direction(Math.abs(x) > Math.abs(y) ? (x > 0 ? 0 : 2) : y > 0 ? 1 : 3);
  });
  for (const end of ["pointercancel", "pointerup"])
    board.addEventListener(end, () => {
      touch = undefined;
    });
  document.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLElement>("[data-dir]");
    if (button) direction(Number(button.dataset.dir));
  });
  const pause = () => {
    // A Static Space iframe can change orientation while the paused scene loads.
    if (lab.playing) lab.pause();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
  });
  window.addEventListener("blur", pause);
  window.addEventListener("pagehide", pause);
  document.addEventListener("freeze", pause);
  window
    .matchMedia("(orientation: portrait)")
    .addEventListener("change", pause);
}
