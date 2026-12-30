import { fmt } from "./ui.ts";

export const colors = [
  "var(--green)",
  "var(--purple)",
  "var(--orange)",
  "var(--blue)",
];
export interface Chart {
  transitions: number[];
  series: (number | undefined)[][];
  markers?: { key: string; transitions: number }[];
}

// Keep coordinates in CSS pixels. Only the tick density changes with width.
function plot({ transitions, series, markers }: Chart, width: number) {
  const values = series.flat().filter((v): v is number => v !== undefined);
  const rawStep = (Math.max(...values) || 1) / 4;
  const scale = 10 ** Math.floor(Math.log10(rawStep));
  const step =
    [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(
      (n) => n * scale >= rawStep,
    )! * scale;
  const precision = Math.max(0, -Math.floor(Math.log10(step))) + 2;
  const number = new Intl.NumberFormat("fr-FR", {
    maximumFractionDigits: precision,
  });
  const end = transitions.at(-1)!;
  const left = 46,
    right = width - 12,
    top = markers ? 32 : 12;
  const bottom = top + Math.min(240, Math.max(132, width * 0.26));
  const x = (v: number) => left + (right - left) * (v / end);
  const y = (v: number) => bottom - (bottom - top) * (v / (4 * step));
  // The last label extends inwards, so reserve a full interval for it.
  const intervals = Math.min(8, Math.max(2, Math.floor((right - left) / 100)));
  const horizontal = Array.from({ length: 5 }, (_, i) => {
    const value = i * step;
    return `<path d="M${left} ${y(value)}H${right}" stroke="var(--line)"/>
    <text class="y-tick" x="${left - 8}" y="${y(value) + 4}" text-anchor="end">${number.format(value)}</text>`;
  });
  const ticks = Array.from({ length: intervals + 1 }, (_, i) => {
    const value = Math.round((end * i) / intervals);
    return `<path d="M${x(value)} ${bottom}v5" stroke="var(--muted)"/>
    <text class="x-tick" x="${x(value)}" y="${bottom + 21}" text-anchor="${i === intervals ? "end" : "middle"}">${fmt(value)}</text>`;
  });
  const guides = markers?.map(
    (m) => `<g transform="translate(${x(m.transitions)} 0)">
    <path d="M0 23V${bottom}" stroke="var(--muted)" stroke-dasharray="4 4"/>
    <rect x="-10" y="1" width="20" height="20" rx="6" fill="var(--tint)"/>
    <text x="0" y="15" text-anchor="middle" class="marker">${m.key}</text></g>`,
  );
  const lines = series.map((samples, i) => {
    const coords = samples.flatMap((v, j) =>
      v === undefined ? [] : [[x(transitions[j]), y(v)]],
    );
    return `<polyline fill="none" points="${coords.join(" ")}" stroke="${colors[i]}" stroke-width="2.25" stroke-linejoin="round"/>
    ${markers ? coords.map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="3" fill="${colors[i]}"/>`).join("") : ""}`;
  });
  return `<svg aria-hidden="true" viewBox="0 0 ${width} ${bottom + 28}">${horizontal.join("")}${ticks.join("")}${guides?.join("") ?? ""}${lines.join("")}</svg>`;
}

export function drawCharts(root: HTMLElement, charts: Chart[]) {
  const observer = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      const el = target as HTMLElement;
      const width = Math.floor(contentRect.width);
      if (width && String(width) !== el.dataset.width) {
        el.dataset.width = String(width);
        el.innerHTML = plot(charts[Number(el.dataset.plot)], width);
      }
    }
  });
  root.querySelectorAll("[data-plot]").forEach((el) => observer.observe(el));
  return observer;
}
