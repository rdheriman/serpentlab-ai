import { story } from "./source.ts";
import { $ } from "../ui.ts";
import { option } from "../studio/catalog.ts";
import type { Chapter } from "./catalog.ts";
import type { Level } from "../engine.ts";
export const select = (id: string) => $<HTMLSelectElement>("ev-" + id);
export class Queue {
  items: string[] = [];
  get live() {
    return select("source").value === "live";
  }
  get available() {
    return Object.values(story.profiles)
      .filter((p) =>
        this.live
          ? p.live
          : Object.values(story.clips).some((c) => c.agent === p.id),
      )
      .sort(
        (a, b) =>
          (a.family === "V1" ? a.steps : Infinity) -
          (b.family === "V1" ? b.steps : Infinity),
      );
  }
  constructor() {
    const list = select("queue"),
      family = select("family"),
      add = select("addition");
    select("seed").value = "40010";
    select("level").value = "8x1";
    const update = (index = 0) => {
      list.innerHTML = this.items
        .map((id, i) => option(i, i + 1 + " · " + story.profiles[id].title))
        .join("");
      list.selectedIndex = Math.max(0, Math.min(index, this.items.length - 1));
      $<HTMLButtonElement>("ev-up").disabled = list.selectedIndex < 1;
      $<HTMLButtonElement>("ev-down").disabled =
        list.selectedIndex >= this.items.length - 1;
      $<HTMLButtonElement>("ev-remove").disabled = this.items.length === 1;
      $<HTMLButtonElement>("ev-add").disabled = this.items.length >= 24;
      $("ev-loaded").textContent = "";
    };
    const rebuild = () => {
      const a = this.available.filter((p) =>
        family.value === "all"
          ? p.family !== "Prototype"
          : family.value === p.family,
      );
      this.items = a.map((p) => p.id);
      add.innerHTML = this.available.map((p) => option(p.id, p.title)).join("");
      update();
    };
    const refresh = () => {
      family.innerHTML =
        option("all", "Toutes · hors prototype") +
        [...new Set(this.available.map((p) => p.family))]
          .map((k) => option(k, k))
          .join("");
      $("ev-note").textContent = this.live
        ? "Départs de développement uniquement. La durée dépend de la partie."
        : "Niveaux et départs fixés par les enregistrements. Prototype disponible en direct uniquement.";
      $("ev-map").hidden = !this.live;
      rebuild();
    };
    select("source").onchange = refresh;
    family.onchange = rebuild;
    list.onchange = () => update(list.selectedIndex);
    $("ev-add").onclick = () => {
      this.items.push(add.value);
      update(this.items.length - 1);
    };
    $("ev-remove").onclick = () => {
      this.items.splice(list.selectedIndex, 1);
      update(list.selectedIndex);
    };
    for (const [id, k] of [
      ["up", -1],
      ["down", 1],
    ] as const)
      $("ev-" + id).onclick = () => {
        const i = list.selectedIndex;
        this.items.splice(i + k, 0, ...this.items.splice(i, 1));
        update(i + k);
      };
    refresh();
  }
  chapters(): Chapter[] {
    return this.items.map((id) => {
      const file = this.live
        ? ""
        : Object.keys(story.clips).find((k) => story.clips[k].agent === id)!;
      const c = story.clips[file];
      return {
        id,
        clip: file,
        actors: [id],
        title: story.profiles[id].title,
        level: c?.level ?? (select("level").value as Level),
        seed: c?.seed ?? Number(select("seed").value),
        source: "Intégrale",
        intro: "Partie complète de développement · fin naturelle",
        protocol: "Développement",
        duration: 0,
        stops: [],
      };
    });
  }
}
