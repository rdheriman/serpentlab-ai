import { inspect } from "./inspection.ts";
import { Workshop } from "./workshop.ts";
import { experience } from "./experience.ts";
import { icon, $ } from "../ui.ts";
import type { Lab } from "../game.ts";
import type { Studio } from "../studio/studio.ts";
import { Player } from "./player.ts";
import "./story.css";
export function install(lab: Lab, studio: Studio) {
  document.body.classList.add("evolved");
  const launch = (id: string) =>
    `<button class="primary" id="ev-${id}">${icon("Play")}Voir l’évolution · 3 min</button>`;
  $("sl-toolbar").insertAdjacentHTML("beforeend", launch("launch"));
  $("sl-study").insertAdjacentHTML("beforebegin", launch("study"));
  experience(lab, studio);
  inspect(studio);
  new Workshop(lab);
  new Player(
    () => {
      studio.pause();
      lab.pause();
    },
    (human) => {
      lab.switchTo(human ? "human" : "watch");
      if (!human)
        document
          .querySelector<HTMLButtonElement>("button[data-mode=solo]")!
          .click();
    },
  );
}
