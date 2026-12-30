import {
  createElement,
  type IconNode,
  Bot,
  Gamepad2,
  ChartColumn,
  TrendingUp,
  Sun,
  Moon,
  Info,
  Play,
  Pause,
  StepForward,
  StepBack,
  RotateCcw,
  Shuffle,
  Hash,
  ChevronDown,
  Clapperboard,
  SlidersHorizontal,
  ArrowRight,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  CornerUpLeft,
  CornerUpRight,
  Target,
  Footprints,
  Timer,
  Eye,
  Network,
  GitCompare,
  Activity,
  Check,
  ShieldCheck,
  TriangleAlert,
  Lightbulb,
  BrainCircuit,
  CodeXml,
  X,
  Keyboard,
  Layers,
  Search,
  Compass,
  RefreshCw,
} from "lucide";
import type { Model, Catalogue } from "./data.ts";
import { facing, type End } from "./engine.ts";
const icons = {
  Bot,
  Gamepad2,
  ChartColumn,
  TrendingUp,
  Sun,
  Moon,
  Info,
  Play,
  Pause,
  StepForward,
  StepBack,
  RotateCcw,
  Shuffle,
  Hash,
  ChevronDown,
  Clapperboard,
  SlidersHorizontal,
  ArrowRight,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  CornerUpLeft,
  CornerUpRight,
  Target,
  Footprints,
  Timer,
  Eye,
  Network,
  GitCompare,
  Activity,
  Check,
  ShieldCheck,
  TriangleAlert,
  Lightbulb,
  BrainCircuit,
  CodeXml,
  X,
  Keyboard,
  Layers,
  Search,
  Compass,
  RefreshCw,
};
export type Icon = keyof typeof icons;
const memo = new Map<IconNode, string>();
export function icon(name: Icon) {
  const node = icons[name];
  if (!memo.has(node))
    memo.set(
      node,
      createElement(node, { "aria-hidden": "true", "stroke-width": "1.85" })
        .outerHTML,
    );
  return memo.get(node)!;
}
export const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
export const fmt = (n: number, d = 0) =>
  n.toLocaleString("fr-FR", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
export const signed = (q: number, d = 3) => (q > 0 ? "+" : "") + fmt(q, d);
export const titles = {
  watch: "Observer l’IA",
  human: "Jouer",
  compare: "Comparer",
  learning: "Apprentissage",
};
export const label = { "0x1": "Facile", "8x1": "Moyen", "4x3": "Difficile" };
export const dir = ["Est", "Sud", "Ouest", "Nord"];
export const arrow: Icon[] = [
  "ArrowRight",
  "ArrowDown",
  "ArrowLeft",
  "ArrowUp",
];
export const turn: Icon[] = ["ArrowUp", "CornerUpLeft", "CornerUpRight"];
export const actions = ["Tout droit", "Gauche", "Droite"];
export function describeAction(direction: number, action: number) {
  const turn = ["Tout droit", "À gauche", "À droite"][action];
  const destination = ["l’est", "le sud", "l’ouest", "le nord"][
    facing(direction, action)
  ];
  return `${turn} vers ${destination}`;
}
export const short = (m: Model) =>
  m.milestone === null ? "Historique" : "G" + m.milestone;
export const reasons: Record<NonNullable<End>, string> = {
  self_collision: "Collision avec le corps",
  out_of_bounds: "Sortie de grille",
  obstacle: "Collision avec un obstacle",
  win: "Victoire",
  inactivity: "Inactivité",
  transition_limit: "Limite de pas",
};
export function name(m: Model, c: Catalogue) {
  return m.model_id === c.aliases.best
    ? "Meilleur · " + fmt(m.episodes!) + " épisodes"
    : m.model_id === c.aliases.last
      ? "Dernier · " + fmt(m.episodes!) + " épisodes"
      : m.episodes === null
        ? "Historique · " + fmt(m.transitions) + " transitions"
        : "G" + m.milestone + " · " + fmt(m.episodes) + " épisodes";
}
export function options(c: Catalogue) {
  return Object.values(c.models)
    .sort((a, b) => (a.episodes ?? Infinity) - (b.episodes ?? Infinity))
    .map((m) => `<option value="${m.model_id}">${name(m, c)}</option>`)
    .join("");
}
export function pick(
  id: string,
  description: string,
  choices: string,
  mark?: Icon,
) {
  return `<div class="select">${mark ? icon(mark) : ""}<select id="${id}" aria-label="${description}">${choices}</select>${icon("ChevronDown")}</div>`;
}
export const button = (cmd: string, title: string, symbol: Icon) =>
  `<button class="square" data-cmd="${cmd}" aria-label="${title}" title="${title}">${icon(symbol)}</button>`;
