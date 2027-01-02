import { draw } from "../board.ts";
import { delta, levels, type Level, type Point } from "../engine.ts";
import { Match, type Lab } from "../game.ts";
import { $, icon, label, reasons, arrow, dir } from "../ui.ts";
import { maps, option } from "../studio/catalog.ts";
import {
  blank,
  copyLevel,
  dimensions,
  initial,
  layout,
  library,
  line,
  parse,
  sizeLimit,
  snake,
  store,
  type Terrain,
} from "./terrain.ts";
import "./workshop.css";

const button = (id: string) => $<HTMLButtonElement>("ws-" + id);
const field = (id: string) => $<HTMLInputElement>("ws-" + id);
const select = (id: string) => $<HTMLSelectElement>("ws-" + id);
const tools = ["Mur", "Gomme", "Départ", "Déplacer la vue"];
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
const markup = `<div class="ws-bar"><h2>${icon("Layers")} Créer un terrain</h2><button class="square" id="ws-close" aria-label="Fermer l’atelier">${icon("X")}</button></div>
<div id="ws-grid"><div class="ws-stage">
<div id="ws-line"><span id="ws-dim"></span><b id="ws-coordinate"></b><button class="square" aria-label="Réduire" id="ws-less">−</button><button id="ws-fit" aria-label="Ajuster le zoom">100 %</button><button class="square" aria-label="Agrandir" id="ws-more">+</button></div>
<div id="ws-viewport"><canvas id="ws-board" tabindex="0" aria-label="Carte personnalisée. Flèches pour déplacer le curseur, espace pour appliquer l’outil."></canvas></div>
<div id="ws-controls"><div class="ws-tools">${tools.map((v, i) => `<button id="ws-tool${i}">${v}</button>`).join("")}</div>
<div class="ws-tools"><button id="ws-undo">Annuler</button><button id="ws-redo">Rétablir</button><button class="primary" id="ws-test">Essayer</button></div></div>
<div id="ws-motion" hidden><div><button class="primary" id="ws-play">Jouer</button><button id="ws-replay">Rejouer</button><button id="ws-back">Brouillon</button></div><div id="ws-pad">${arrow.map((a, i) => `<button id="ws-dir${i}" aria-label="${dir[i]}">${icon(a)}</button>`).join("")}</div></div>
</div>
<div class="ws-options">
<p id="ws-status" role="status"></p>
<div id="ws-edit">
<label>Nom<input id="ws-name" maxlength="48" autocomplete="off"></label>
<div class="ws-pair">${[
  ["width", "Largeur"],
  ["height", "Hauteur"],
]
  .map(
    ([id, l]) =>
      `<label>${l}<input type="number" id="ws-${id}" min="8" max="30" inputmode="numeric"></label>`,
  )
  .join("")}</div>
<div class="ws-pair"><label>Cap<select id="ws-direction">${dir.map((v, i) => option(i, v)).join("")}</select></label><label>Départ<select id="ws-seed">${maps.seeds.map((n) => option(n, n)).join("")}</select></label></div>
<div class="ws-pair"><button id="ws-clear">Grille vide</button><select id="ws-copy" aria-label="Copier un niveau officiel"><option value="">Copier…</option>${levels.map((l) => option(l, label[l])).join("")}</select></div>
<div class="ws-pair"><button id="ws-save">Sauvegarder</button><button id="ws-duplicate">Dupliquer</button></div>
<label>Mes terrains<select id="ws-library"></select></label><div class="ws-pair"><button id="ws-open">Ouvrir</button><button id="ws-delete">Supprimer</button></div>
<div class="ws-pair"><button id="ws-import">Importer</button><button id="ws-export">Exporter JSON</button></div>
<input type="file" id="ws-file" hidden accept=".json,application/json">
<details><summary>Aide à la création</summary><p>Chaque côté accepte de 8 à 30 cases. Glissez pour tracer un mur. Placez la tête, puis choisissez son cap. La gomme retire les murs. Pincez avec deux doigts ou utilisez + et −. Au clavier, déplacez le curseur avec les flèches et appliquez avec Espace. Maj + flèche trace en continu.</p><p>Un serpent alterne les couleurs du damier. Si leurs effectifs diffèrent de plus d’une case libre, il ne peut pas remplir la carte.</p></details>
</div>
<p id="ws-notice" role="status"></p>
<p>Jeu humain · score personnel hors classement. Les IA restent sur les trois terrains officiels 15 × 15.</p>
</div></div>`;
export class Workshop {
  private box = document.createElement("dialog");
  private canvas: HTMLCanvasElement;
  private port: HTMLElement;
  private draft = blank();
  private history: Terrain[] = [];
  private redo: Terrain[] = [];
  private cursor: Point = [0, 0];
  private tool = 0;
  private zoom = 1;
  private valid = false;
  private match?: Match;
  private timer = 0;
  private revision = 0;
  private open: () => void;
  constructor(lab: Lab) {
    const box = this.box;
    box.id = "workshop";
    box.className = "ev-modal";
    box.setAttribute("aria-label", "Atelier de terrains");
    box.innerHTML = markup;
    document.body.append(box);
    $("ev-personal").insertAdjacentHTML(
      "afterbegin",
      `<button class="primary" id="ws-launch">${icon("Layers")}Créer un terrain</button>`,
    );
    const small = matchMedia("(max-width:960px) and (orientation:portrait)");
    const move = () => {
      if (small.matches)
        document.querySelector(".tools")!.prepend(button("launch"));
      else $("ev-personal").prepend(button("launch"));
    };
    small.addEventListener("change", move);
    move();
    this.canvas = $<HTMLCanvasElement>("ws-board");
    this.port = $("ws-viewport");
    this.open = () => {
      lab.pause();
      if (!box.open) box.showModal();
      this.fill();
      this.list();
      if (this.match) this.paint();
      else this.refresh();
    };
    button("launch").onclick = this.open;
    const close = () => {
      this.pause();
      box.close();
      if (location.hash === "#atelier")
        history.replaceState(null, "", location.pathname);
    };
    button("close").onclick = close;
    box.oncancel = (event) => {
      event.preventDefault();
      close();
    };
    this.links(lab, close);
    this.editing();
    this.storage();
    this.playback();
    this.bindCanvas();
    new ResizeObserver(() => {
      if (box.open) this.paint();
    }).observe(this.port);
  }
  private links(lab: Lab, close: () => void) {
    const enter = () => {
      if (location.hash === "#atelier") {
        lab.switchTo("human");
        this.open();
      } else if (this.box.open) close();
    };
    addEventListener("hashchange", enter);
    if (location.hash === "#atelier") queueMicrotask(enter);
  }
  private inform(message = "") {
    $("ws-notice").textContent = message;
  }
  private list(id?: string) {
    const list = select("library");
    list.replaceChildren();
    try {
      for (const t of library()) list.add(new Option(t.name, t.name));
      if (id) list.value = id;
    } catch {
      this.inform("Stockage local indisponible. L’export reste possible.");
    }
    button("delete").disabled = button("open").disabled = !list.length;
    if (!list.length) list.add(new Option("Aucun terrain enregistré", ""));
  }
  private fill() {
    const d = this.draft;
    for (const k of ["width", "height", "name", "direction", "seed"] as const)
      field(k).value = String(d[k]);
  }
  private refresh() {
    const d = this.draft;
    button("undo").disabled = !this.history.length;
    button("redo").disabled = !this.redo.length;
    this.valid = false;
    try {
      if (
        !dimensions(field("width").valueAsNumber, field("height").valueAsNumber)
      )
        throw Error("Dimensions entières de 8 à 30");
      const { warning, impossible } = layout(d);
      $("ws-status").textContent = warning;
      $("ws-status").dataset.tone =
        impossible || warning.startsWith("Attention") ? "warn" : "ok";
      this.valid = true;
    } catch (e) {
      $("ws-status").textContent = "Invalide · " + (e as Error).message;
      $("ws-status").dataset.tone = "error";
    }
    for (const k of ["save", "test", "export", "duplicate"])
      button(k).disabled = !this.valid;
    this.paint();
  }
  private push() {
    this.history.push(this.draft);
    if (this.history.length > 80) this.history.shift();
    this.redo = [];
  }
  private replace(d: Terrain, remember = true) {
    if (remember) this.push();
    this.draft = d;
    this.revision++;
    if (this.cursor[0] >= d.width || this.cursor[1] >= d.height)
      this.cursor = [0, 0];
    this.inform();
    this.fill();
    this.refresh();
  }
  private editing() {
    const btn = (n: number) => button("tool" + n);
    tools.forEach(
      (_, i) =>
        (btn(i).onclick = () => {
          this.tool = i;
          if (this.box.open) this.paint();
          tools.forEach((_, j) =>
            btn(j).setAttribute("aria-pressed", String(i === j)),
          );
        }),
    );
    btn(0).click();
    button("undo").onclick = () => {
      if (this.history.length) {
        this.redo.push(this.draft);
        this.replace(this.history.pop()!, false);
      }
    };
    button("redo").onclick = () => {
      if (this.redo.length) {
        this.history.push(this.draft);
        this.replace(this.redo.pop()!, false);
      }
    };
    for (const k of ["width", "height"]) {
      field(k).oninput = () => {
        this.valid = false;
        for (const id of ["save", "test", "export", "duplicate"])
          button(id).disabled = true;
      };
      field(k).onchange = () => {
        const width = field("width").valueAsNumber,
          height = field("height").valueAsNumber;
        if (!dimensions(width, height)) {
          this.refresh();
          return;
        }
        const d = this.draft;
        const walls = d.walls.filter(([x, y]) => x < width && y < height);
        const head =
          d.head[0] < width && d.head[1] < height
            ? d.head
            : blank(width, height).head;
        this.replace({ ...d, width, height, head, walls });
      };
    }
    field("name").onchange = () =>
      this.replace({ ...this.draft, name: field("name").value });
    for (const key of ["seed", "direction"])
      select(key).onchange = () =>
        this.replace({ ...this.draft, [key]: Number(select(key).value) });
    button("clear").onclick = () =>
      this.replace({
        ...blank(this.draft.width, this.draft.height),
        seed: this.draft.seed,
        name: this.draft.name,
      });
    select("copy").onchange = () => {
      if (select("copy").value)
        this.replace(copyLevel(select("copy").value as Level, this.draft.seed));
      select("copy").value = "";
    };
    button("more").onclick = () => this.scale(this.zoom + 0.5);
    button("less").onclick = () => this.scale(this.zoom - 0.5);
    button("fit").onclick = () => this.scale(1);
  }
  private storage() {
    button("save").onclick = () => {
      try {
        const all = library(),
          i = all.findIndex((d) => d.name === this.draft.name);
        if (
          i >= 0 &&
          JSON.stringify(this.draft) !== JSON.stringify(all[i]) &&
          !confirm("Remplacer le terrain enregistré ?")
        )
          return;
        all[i === -1 ? all.length : i] = this.draft;
        store(all);
        this.list(this.draft.name);
        this.inform("Terrain sauvegardé.");
      } catch {
        this.inform(
          "Sauvegarde indisponible ou bibliothèque pleine. Exportez le JSON.",
        );
      }
    };
    for (const key of ["duplicate", "open", "delete"])
      button(key).onclick = () => {
        try {
          const saved = library(),
            name = select("library").value;
          if (key === "duplicate") {
            let i = 1,
              candidate = "";
            do {
              candidate = this.draft.name.slice(0, 34) + " · copie " + i++;
            } while (saved.some((t) => t.name === candidate));
            this.replace({ ...this.draft, name: candidate });
            button("save").click();
          } else if (key === "open") {
            const terrain = saved.find((d) => d.name === name);
            if (terrain) this.replace(terrain);
          } else if (
            confirm("Supprimer le terrain enregistré « " + name + " » ?")
          ) {
            store(saved.filter((t) => t.name !== name));
            this.list();
          }
        } catch {
          this.inform("Stockage indisponible. Utilisez l’export JSON.");
        }
      };
    button("export").onclick = () => {
      if (!this.valid) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify(this.draft)], { type: "application/json" }),
      );
      a.download = "serpentlab-terrain-v1.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    const input = field("file");
    button("import").onclick = () => input.click();
    input.onchange = async () => {
      const file = input.files?.[0];
      input.value = "";
      if (!file) return;
      const revision = ++this.revision;
      try {
        if (file.size > sizeLimit) throw Error("Taille maximale · 32 Kio");
        const terrain = parse(await file.text());
        if (revision === this.revision && !this.match) {
          this.replace(terrain);
          this.inform("Terrain importé.");
        }
      } catch (e) {
        this.inform("Import refusé · " + (e as Error).message);
      }
    };
  }
  private scale(value: number, x = 0.5, y = 0.5) {
    const p = this.port,
      old = this.canvas.getBoundingClientRect(),
      cx = p.clientWidth * x,
      cy = p.clientHeight * y;
    this.zoom = Math.max(1, Math.min(5, value));
    this.paint();
    const now = this.canvas.getBoundingClientRect();
    p.scrollLeft = ((p.scrollLeft + cx) * now.width) / old.width - cx;
    p.scrollTop = ((p.scrollTop + cy) * now.height) / old.height - cy;
  }
  private paint() {
    const canvas = this.canvas,
      d = this.draft;
    const unit = Math.min(
      this.port.clientWidth / d.width,
      this.port.clientHeight / d.height,
    );
    if (!unit) return;
    canvas.style.width =
      Math.max(1, Math.floor(unit * d.width * (this.match ? 1 : this.zoom))) +
      "px";
    const state =
      this.match?.state ??
      (this.valid
        ? initial(d)
        : {
            ...initial(blank(d.width, d.height)),
            body: snake(d),
            direction: d.direction,
            target: null,
            obstacles: d.walls,
          });
    draw(canvas, state);
    $("ws-dim").textContent = d.width + " × " + d.height;
    button("fit").textContent = fmtZoom(this.zoom);
    if (this.match) {
      $("ws-coordinate").textContent =
        state.score +
        " pommes · " +
        state.steps +
        " pas · " +
        state.since +
        "/150";
      canvas.setAttribute("aria-label", $("ws-coordinate").textContent);
      if (state.end_reason) {
        this.pause();
        $("ws-status").textContent = reasons[state.end_reason];
        button("play").disabled = true;
      }
      return;
    }
    const [x, y] = this.cursor;
    $("ws-coordinate").textContent = `C ${x + 1} · L ${y + 1}`;
    canvas.setAttribute(
      "aria-label",
      `${d.width} sur ${d.height}, colonne ${x + 1}, ligne ${y + 1}. ${tools[this.tool]}. Flèches et espace.`,
    );
    const ctx = canvas.getContext("2d")!;
    ctx.strokeStyle = "#ffe793";
    ctx.lineWidth = 0.09;
    ctx.strokeRect(x + 0.045, y + 0.045, 0.91, 0.91);
  }

  private mark(from: Point, to: Point, remember = true) {
    this.cursor = to;
    if (this.tool === 3) {
      this.paint();
      return;
    }
    if (this.tool === 2) {
      this.replace({ ...this.draft, head: to }, remember);
      return;
    }
    const walls = new Map(this.draft.walls.map((p) => [p.join(), p]));
    for (const p of line(from, to)) {
      if (this.tool === 0) walls.set(p.join(), p);
      else walls.delete(p.join());
    }
    this.replace({ ...this.draft, walls: [...walls.values()] }, remember);
  }
  private bindCanvas() {
    const canvas = this.canvas,
      points = new Map<number, Point>();
    const coords = (e: PointerEvent): Point => {
      const box = canvas.getBoundingClientRect();
      const cell = (v: number, n: number) =>
        Math.max(0, Math.min(n - 1, Math.floor(v * n)));
      return [
        cell((e.clientX - box.left) / box.width, this.draft.width),
        cell((e.clientY - box.top) / box.height, this.draft.height),
      ];
    };
    let start: Point | undefined,
      previous: Point | undefined,
      pinched = false,
      distance = 0,
      dragging = false;
    const span = () => {
      const [a, b] = points.values();
      return Math.hypot(a[0] - b[0], a[1] - b[1]);
    };
    canvas.onpointerdown = (e) => {
      if (points.size >= 2) return;
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      points.set(e.pointerId, [e.clientX, e.clientY]);
      if (points.size === 2) {
        pinched = true;
        distance = span();
        return;
      }
      pinched = dragging = false;
      start = previous = coords(e);
    };
    canvas.onpointermove = (e) => {
      const last = points.get(e.pointerId);
      if (!last) return;
      const dx = e.clientX - last[0],
        dy = e.clientY - last[1];
      if (this.match) {
        if (start && Math.max(Math.abs(dx), Math.abs(dy)) >= 14) {
          this.turn(
            Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 0 : 2) : dy > 0 ? 1 : 3,
          );
          start = undefined;
        }
        return;
      }
      points.set(e.pointerId, [e.clientX, e.clientY]);
      if (pinched) {
        if (points.size === 2) {
          const next = span(),
            [a, b] = points.values(),
            r = this.port.getBoundingClientRect();
          if (distance > 0)
            this.scale(
              (this.zoom * next) / distance,
              ((a[0] + b[0]) / 2 - r.left) / r.width,
              ((a[1] + b[1]) / 2 - r.top) / r.height,
            );
          distance = next;
        }
        return;
      }
      if (this.tool === 3) {
        this.port.scrollBy(-dx, -dy);
        return;
      }
      const pos = coords(e);
      if (previous && pos.join() !== previous.join()) {
        this.mark(previous, pos, !dragging);
        previous = pos;
        dragging = true;
      }
    };
    const release = (e: PointerEvent) => {
      if (
        points.has(e.pointerId) &&
        !this.match &&
        !pinched &&
        !dragging &&
        start &&
        e.type === "pointerup"
      )
        this.mark(start, coords(e));
      points.delete(e.pointerId);
      start = previous = undefined;
    };
    canvas.onpointerup = canvas.onpointercancel = release;
    this.box.addEventListener("keydown", (e) => {
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target as Element).closest("input,select")
      )
        return;
      const index = keys[e.key.toLowerCase()];
      if (this.match) {
        if (index !== undefined) {
          e.preventDefault();
          if (!e.repeat) this.turn(index);
        }
        if (e.code === "Space" && e.target === canvas) {
          e.preventDefault();
          button("play").click();
        }
        return;
      }
      if (e.target !== canvas) return;
      if (e.code === "Space") {
        e.preventDefault();
        this.mark(this.cursor, this.cursor);
      }
      if (index === undefined) return;
      e.preventDefault();
      const [x, y] = this.cursor,
        [dx, dy] = delta[index],
        d = this.draft;
      const p: Point = [
        Math.max(0, Math.min(d.width - 1, x + dx)),
        Math.max(0, Math.min(d.height - 1, y + dy)),
      ];
      if (e.shiftKey) this.mark(this.cursor, p);
      else {
        this.cursor = p;
        this.paint();
      }
      if (this.zoom > 1) {
        this.port.scrollLeft =
          ((p[0] + 0.5) * canvas.clientWidth) / d.width -
          this.port.clientWidth / 2;
        this.port.scrollTop =
          ((p[1] + 0.5) * canvas.clientHeight) / d.height -
          this.port.clientHeight / 2;
      }
    });
  }
  private pause() {
    clearInterval(this.timer);
    this.timer = 0;
    button("play").textContent = this.match?.state.steps
      ? "Reprendre"
      : "Jouer";
  }
  private turn(index: number) {
    if (!this.match || this.match.state.end_reason) return;
    this.match.queue(index);
    if (!this.timer) button("play").click();
  }
  private playback() {
    const test = (active: boolean) => {
      this.pause();
      this.revision++;
      this.box.classList.toggle("trial", active);
      $("ws-edit").hidden = $("ws-controls").hidden = active;
      $("ws-motion").hidden = !active;
      this.inform();
      if (active) {
        this.match = new Match("0x1", this.draft.seed);
        this.match.state = initial(this.draft);
        $("ws-status").textContent =
          "Flèches, ZQSD ou glissement sur la grille. 150 déplacements sans collecte mettent fin à la partie.";
        $("ws-status").dataset.tone = "ok";
        button("play").disabled = false;
        button("play").textContent = "Jouer";
        this.port.scrollTo(0, 0);
        this.paint();
      } else {
        this.match = undefined;
        this.refresh();
      }
      this.box.scrollTop = 0;
      this.canvas.focus({ preventScroll: true });
    };
    button("test").onclick = button("replay").onclick = () => test(true);
    button("back").onclick = () => test(false);
    button("play").onclick = () => {
      if (this.timer) return this.pause();
      if (!this.match || this.match.state.end_reason) return;
      button("play").textContent = "Pause";
      this.timer = window.setInterval(() => {
        this.match?.advance();
        this.paint();
      }, 200);
    };
    arrow.forEach((_, i) => (button("dir" + i).onclick = () => this.turn(i)));
    matchMedia("(orientation: portrait)").addEventListener("change", () =>
      this.pause(),
    );
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.pause();
    });
    window.addEventListener("blur", () => this.pause());
  }
}
const fmtZoom = (z: number) => Math.round(z * 100) + " %";
