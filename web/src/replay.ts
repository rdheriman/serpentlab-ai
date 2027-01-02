import "./replay.css";
import { $, fmt, icon, label } from "./ui.ts";
import { load, pair, type Pair, type Key } from "./replay-data.ts";
import { layout, paint } from "./replay-view.ts";

const button = (name: string) => $<HTMLButtonElement>("rp-" + name);
const select = (name: string) => $<HTMLSelectElement>("rp-" + name);

export class Replay {
  private preferred = true;
  private version = 0;
  private current?: Pair;
  private played = 0;
  private frame = 0;
  private anchor = 0;
  private cache = new Map<Key, Awaited<ReturnType<typeof load>>>();
  private get active() {
    return !$("rp").hidden;
  }
  private get limited() {
    return select("horizon").value === "limited";
  }
  private get max() {
    return Math.min(this.current!.total, this.limited ? 1500 : Infinity);
  }
  private get slider() {
    return $<HTMLInputElement>("rp-position");
  }
  constructor(refresh: () => void) {
    document.querySelector("main")!.insertAdjacentHTML("afterbegin", layout);
    const change = (mode: boolean) => {
      this.preferred = mode;
      refresh();
      (mode ? button("live") : button("open")).focus({ preventScroll: true });
    };
    button("live").onclick = () => change(false);
    button("open").onclick = () => change(true);
    select("scene").onchange = () => void this.choose();
    select("horizon").onchange = () => this.seek(this.played);
    select("speed").onchange = () => {
      this.anchor = performance.now();
    };
    this.slider.oninput = () => this.seek(this.slider.valueAsNumber);
    button("start").onclick = () => this.seek(0);
    button("prev").onclick = () => this.seek(this.played - 1);
    button("next").onclick = () => this.seek(this.played + 1);
    button("first").onclick = () => this.seek(this.current!.first - 1);
    button("play").onclick = () => this.toggle();
    button("edit").onclick = () =>
      this.seek(this.jump(this.current!.right.edits));
    button("apple").onclick = () =>
      this.seek(this.jump(this.current!.collects));
    const pause = () => this.pause();
    for (const type of ["blur", "pagehide"])
      window.addEventListener(type, pause);
    document.addEventListener("visibilitychange", pause);
    matchMedia("(orientation: portrait)").addEventListener("change", pause);
    document.addEventListener(
      "keydown",
      (e) => {
        if (
          !this.active ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          document.querySelector("dialog[open]") ||
          e.target instanceof HTMLSelectElement ||
          e.target instanceof HTMLInputElement
        )
          return;
        if (e.code === "Space" && !(e.target instanceof HTMLButtonElement)) {
          e.stopPropagation();
          e.preventDefault();
          if (!e.repeat && this.current) this.toggle();
        } else if (
          this.current &&
          ["ArrowLeft", "ArrowRight"].includes(e.key)
        ) {
          e.preventDefault();
          this.seek(this.played + (e.key === "ArrowRight" ? 1 : -1));
        }
      },
      true,
    );
    const observer = new ResizeObserver(() => this.render());
    for (const side of ["left", "right"]) {
      button("show-" + side).onclick = () => this.show(side);
      observer.observe($("rp-" + side + "-canvas"));
    }
    this.show("right");
    void this.choose();
  }
  sync(watch: boolean) {
    const active = watch && this.preferred;
    $("rp").hidden = !active;
    document.body.dataset.replay = String(active);
    document.querySelector<HTMLElement>(".headline")!.hidden = active;
    button("open").hidden = !watch || active;
    $<HTMLInputElement>("seed").disabled = active;
    if (active) $<HTMLButtonElement>("verify").disabled = true;
    else this.pause();
    return active;
  }
  private show(side: string) {
    $("rp-pair").dataset.side = side;
    for (const name of ["left", "right"])
      button("show-" + name).setAttribute(
        "aria-pressed",
        String(side === name),
      );
  }
  private async choose() {
    const version = ++this.version;
    this.pause();
    this.current = undefined;
    const selection = select("scene"),
      v1 = selection.value === "witness",
      key = v1 ? "detour" : (selection.value as Key);
    const message = $("rp-message");
    message.hidden = false;
    message.textContent = "Vérification de la scène…";
    $("rp-loaded").hidden = true;
    try {
      const data = this.cache.get(key) ?? (await load(key));
      if (version !== this.version) return;
      const scene = pair(data, v1);
      this.cache.set(key, data);
      this.current = scene;
      const proofs = Array.from(data.tracks.values(), (t) => [
        t.agent,
        t.steps,
        t.proof,
      ]);
      $("rp-loaded").dataset.verified = JSON.stringify(proofs);
      $("rp-note").innerHTML =
        `<b>${label[data.level]} · Graine fixe ${data.seed} · ${scene.right.changes} interventions de Q07</b>
     <span>Exemple de développement. L’écart final dépend de toute la partie.</span>
     <details><summary>Comment lire la scène</summary><p>${v1 ? "G11000 utilise 57 entrées. Son premier désaccord avec T4 peut précéder l’intervention de Q07." : "Les deux T4 ont les mêmes 72 entrées et les mêmes poids."} Le vert indique le maximum des trois Q. Q07 intervient quand il modifie la proposition de son réseau. Chaque flèche blanche montre le coup retenu. Le plan affiché est celui disponible avant ce coup.</p>
     <p>Le remplissage mesure les cases occupées par le serpent parmi les cases jouables. Chaque partie garde ses propres tirages. Un plateau terminé reste fixe. Une intervention s’affiche avant le coup, une collecte après. La limite d’inactivité reste à 150 déplacements.</p>
     <p>Flèches gauche et droite pour avancer ou reculer, espace pour lire ou suspendre hors des commandes. Relecture locale uniquement, graine verrouillée et prédiction V2 en direct désactivée.</p></details>`;
      message.hidden = true;
      $("rp-loaded").hidden = false;
      this.seek(scene.first - 1);
    } catch {
      if (version !== this.version) return;
      this.current = undefined;
      $("rp-loaded").hidden = true;
      message.textContent = `Scène incohérente ou indisponible · ${selection.selectedOptions[0].text}. Vérifiez le paquet local. `;
      const retry = document.createElement("button");
      retry.textContent = "Réessayer";
      retry.onclick = () => void this.choose();
      message.append(retry);
    }
  }
  private jump(points: number[]) {
    return points.find((i) => i > this.played && i <= this.max) ?? Infinity;
  }
  private stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
  pause() {
    if (this.frame) {
      this.stop();
      this.render();
    }
  }
  private seek(n: number) {
    if (!this.current) return;
    this.stop();
    this.played = Math.max(0, Math.min(n, this.max));
    this.render();
  }
  private toggle() {
    if (this.frame) {
      this.pause();
      return;
    }
    if (this.played === this.max) {
      if (this.max < this.current!.total) select("horizon").value = "natural";
      else this.played = 0;
    }
    this.anchor = performance.now();
    const tick = (now: number) => {
      const period = 1000 / Number(select("speed").value);
      const count = Math.floor((now - this.anchor) / period);
      if (count > 0) {
        this.anchor += count * period;
        this.played = Math.min(this.played + count, this.max);
        if (this.played === this.max) this.stop();
        this.render();
      }
      if (this.frame) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
    this.render();
  }
  private render() {
    if (!this.active || !this.current) return;
    const n = this.played,
      p = this.current;
    const { done, cap } = paint(p, n, this.limited);
    $("rp-status").textContent = this.frame
      ? "En lecture"
      : done
        ? "Fin"
        : "En pause";
    $("rp-status").classList.toggle("live", !!this.frame);
    this.slider.max = String(this.max);
    this.slider.valueAsNumber = n;
    $("rp-progress").textContent = fmt(n) + " pas joués";
    $("rp-next-step").textContent = cap
      ? "Plafond"
      : done
        ? "Fin"
        : "Coup " + fmt(n + 1);
    const play = button("play");
    play.innerHTML = this.frame
      ? icon("Pause") + " Pause"
      : done
        ? icon("RotateCcw") + " Revoir"
        : cap
          ? icon("Play") + " Continuer"
          : icon("Play") + " Lecture";
    for (const id of ["start", "prev"]) button(id).disabled = n === 0;
    button("next").disabled = n === this.max;
    button("edit").disabled = this.jump(p.right.edits) > this.max;
    button("apple").disabled = this.jump(p.collects) > this.max;
  }
}
