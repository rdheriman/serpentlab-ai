import { icon, button, pick, titles, arrow, label, type Icon } from "./ui.ts";
import { levels } from "./engine.ts";
export const panels = {
  decision: "Décision",
  vision: "Vision",
  network: "Réseau",
  duel: "Duel",
};
export type Panel = keyof typeof panels;
const tabs: Icon[] = ["Activity", "Eye", "Network", "GitCompare"];
const nav: Icon[] = ["Bot", "Gamepad2", "ChartColumn", "TrendingUp"];

export const layout = `
<header><div class="top">
 <div class="brand"><img src="./serpentlab.svg" width="35" height="35" alt="">SerpentLab<span>AI</span></div>
 <nav aria-label="Navigation">${Object.entries(titles)
   .map(
     ([key, value], i) =>
       `<button data-view="${key}">${icon(nav[i])}<span>${value}</span></button>`,
   )
   .join("")}</nav>
 <div class="tools"><button id="theme" class="square" aria-label="Changer de thème">${icon("Sun")}</button><button id="about" class="square" aria-label="À propos" title="À propos">${icon("Info")}</button></div>
</div></header>
<main>
<div class="headline"><div class="inline"><h1 id="title"></h1><span class="status" id="status"></span></div>
<div id="scene-tools" class="inline">${pick("scene", "Exemple guidé", '<option value="detour">Contournement</option><option value="avoidable">Collision évitable</option><option value="trapped">Impasse</option><option value="free">Partie libre</option>', "Clapperboard")}
<button id="free" class="flat">${icon("Gamepad2")} Partie libre</button></div>
</div>
<section id="game">
<div class="arena">
 <div class="stats">
 <div>${icon("Target")}<span>Score</span><b id="score">0</b></div>
 <div>${icon("Footprints")}<span>Pas joués</span><b id="steps">0</b></div>
 <div>${icon("Timer")}<span>Sans collecte</span><b id="since"></b></div>
 </div>
 <div class="board"><canvas id="board" width="600" height="600" aria-label="Terrain de jeu de 15 par 15" tabindex="0"></canvas>
 <div id="end" role="status" hidden><strong id="reason"></strong><button class="primary" data-cmd="replay">${icon("RotateCcw")} Rejouer</button></div>
 </div>
 <div class="playback">
 <div class="transport">
 ${button("replay", "Rejouer la carte", "RotateCcw")}
 ${button("back", "Pas précédent", "StepBack")}
 <button class="primary" data-cmd="toggle"></button>
 ${button("next", "Pas suivant", "StepForward")}
 </div>
 <div class="rates" role="group" aria-label="Vitesse de lecture">${[2, 5, 10, 20, 50].map((v) => `<button data-speed="${v}" title="${v} pas par seconde" aria-label="${v} pas par seconde">${v}</button>`).join("")}<small>pas/s</small></div>
 <div id="pad" aria-label="Directions">${arrow.map((a, i) => `<button data-dir="${i}" aria-label="${["Droite", "Bas", "Gauche", "Haut"][i]}">${icon(a)}</button>`).join("")}</div>
 </div>
 <div id="brief"></div>
 <div id="feedback" role="alert"></div>
</div>
<aside>
 <section class="card config">
 <h2>${icon("SlidersHorizontal")} Configuration</h2>
 <div class="model-field"><label for="model">Modèle DQN</label>${pick("model", "Modèle DQN", "", "BrainCircuit")}<small id="model-info"></small></div>
 <div class="fields">
 <div><span class="label">Difficulté</span>
 <div class="segments" role="group" aria-label="Difficulté">${levels.map((l) => `<button data-level="${l}">${label[l]}</button>`).join("")}</div></div>
 <form id="seed-form"><label for="seed">Graine</label><div class="seed-row">
 <div class="input">${icon("Hash")}<input inputmode="numeric" id="seed" pattern="[0-9]+" required maxlength="10" autocomplete="off" aria-label="Graine">
 <button id="apply" hidden title="Appliquer" aria-label="Appliquer">${icon("Check")}</button></div>
 <button type="button" data-cmd="other" class="square" title="Autre carte" aria-label="Autre carte">${icon("Shuffle")}</button></div></form>
 </div>
 </section>
 <section id="inspector" class="card">
 <div class="tabs">${Object.entries(panels)
   .map(
     ([k, v], i) => `<button data-panel="${k}">${icon(tabs[i])}${v}</button>`,
   )
   .join("")}</div>
 <div id="analysis"></div><div id="api"></div>
 </section>
 <section id="instructions" class="card"><h2>${icon("Keyboard")} Commandes</h2>
 <p>Guidez le serpent avec les flèches, ZQSD, la croix ou un glissement sur le plateau. Appuyez sur Espace pendant le jeu pour faire une pause.</p><p>Collectez les cibles corail sans heurter les bords, votre corps ou les obstacles. La partie s’arrête après 150 déplacements sans collecte ou 1 500 pas.</p></section>
</aside></section>
<section id="metrics" hidden></section>
</main>
<dialog id="info"><form method="dialog"><button class="square" aria-label="Fermer">${icon("X")}</button></form>
<h2>À propos de SerpentLab AI</h2>
<p>Le DQN apprend à estimer les récompenses futures de trois actions. Le navigateur exécute le réseau ONNX en local sur le même moteur de règles que le jeu.</p>
<p>Le pipeline Python utilise Stable-Baselines3 et PyTorch. MLflow suit l’entraînement et DVC décrit les étapes du pilote. La validation détermine le meilleur modèle avant le test final.</p>
<div id="links"></div></dialog>`;
