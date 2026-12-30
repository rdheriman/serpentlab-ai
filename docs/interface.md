# Démonstration locale de SerpentLab AI

## Lancer l’application

Depuis la racine, utiliser Node 24, npm 11, uv et Python 3.12. Conserver les
25 fichiers publics de `artifacts/m03/v1/` ensemble. Vite lit le catalogue,
vérifie les empreintes des modèles et produit `web/dist/` avec les JSON, ONNX,
polices et ressources WASM locales. Servir ce répertoire en HTTP. La page
fonctionne sans serveur Python. Aucune copie manuelle des modèles n’est nécessaire.

```sh
npm --prefix web ci
npm --prefix web run build
npm --prefix web run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

Ouvrir [le site local](http://127.0.0.1:4173/). En développement,
`npm --prefix web run dev -- --host 127.0.0.1` permet de travailler sur les sources.
Pour la vérification facultative, lancer dans un autre terminal à la racine
la commande suivante. Arrêter chaque serveur avec Ctrl+C.

```sh
uv run --locked --isolated --no-default-groups --group api python -m serpentlab.api
```

## Parcours du jury

- **Observer l’IA** ouvre le meilleur modèle de validation avant le pas 174.
  Les pas commencent à 1. Rejouer les décisions 174 à 177 en moyen, graine
  20 000. En facile, comparer le pas 748 de la même graine au pas 160 de
  la graine 20 001. Les scènes sont rejouées depuis la graine puis vérifiées
  contre M03. Le retour arrière restaure également le tirage des cibles.
- **Décision** affiche le cap, le prochain choix et le risque immédiat. Le
  premier maximum des Q pilote la partie. Chaque Q estime le retour futur
  actualisé. **Vision** présente les 49 cases et 8 entrées globales. **Réseau**
  lit les deux ReLU mesurées, absentes de la référence historique. **Duel**
  compare deux modèles sur les mêmes entrées et suit le pilote jusqu’au
  prochain désaccord. La lecture attend chaque décision, même à 50 pas/s.
- **Jouer** conserve une partie indépendante. Utiliser les flèches, ZQSD, la
  croix ou un glissement. Un seul changement de direction est accepté par pas.
  Une collision compte comme un pas sans déplacement. Rejouer garde la graine.
  Autre carte l’incrémente sur 32 bits. En facile, le terrain reste vide.
- **Comparer** sépare la validation de 30 scénarios par niveau du test final
  de 100 par niveau. G0 est distinct de l’agent aléatoire. Les pas moyens
  manquent en validation. Les causes de fin et boucles de validation ne sont
  publiées que pour les trois niveaux réunis.
- **Apprentissage** distingue les 16 jalons observés des 9 politiques exportées
  de la campagne. G12000 correspond à 12 002 épisodes réels. Les 120 relevés
  cumulatifs de `training.json` franchissent des seuils de 100 épisodes, parfois
  avec dépassement. Un export par épisode est nécessaire pour le score brut.
  Pour lisser sur 20 ou 100 parties, fournir ces scores ou des agrégats exacts.

## Vérifier une décision

En pause, **Vérifier avec l’API** compare l’état courant avec ONNX Runtime CPU.
Le service accepte les identifiants et alias de `GET /models`, jamais des chemins.
Le contrat de `POST /predict` exige 57 nombres finis entre −1 et 1. L’exemple de
[la documentation FastAPI](http://127.0.0.1:8000/docs) vient de `prediction.json`
et correspond au pas 748, action 2. Consulter aussi `GET /health` et `GET /metrics`.

```sh
python3 -c 'import json; d=json.load(open("artifacts/m03/v1/prediction.json")); print(json.dumps({k:d[k] for k in ("model_id","observation")}))' |
  curl -fsS -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:8000/predict
```

Configurer `SERPENTLAB_HOST`, `SERPENTLAB_PORT` et `SERPENTLAB_ORIGINS`
(origines séparées par des virgules). Les origines par défaut sont localhost
et 127.0.0.1 en HTTP sur 5173 et 4173. Côté Vite, définir avant compilation
`VITE_API_URL` (boucle locale par défaut uniquement avec le serveur de développement), et éventuellement
`VITE_REPOSITORY_URL` et `VITE_PIPELINE_URL`. Ces valeurs sont publiques. Le paquet statique accepte aussi `config.js` et désactive la vérification sans URL.
Le contrôle compare identifiant, SHA-256, versions des règles et de l’encodage,
puis Q et action. Le délai maximal est de quatre secondes. Le jeu chargé
continue hors ligne. Un rechargement de la page nécessite le serveur statique.

## Reproduire les contrôles

```sh
uv sync --locked --group export --group api
npm --prefix web run typecheck
npm --prefix web test
(cd web && npx playwright install chromium)
npm --prefix web run recette
```

Libérer le port 8000 avant la recette. Elle construit la version de production,
compare les sorties Python et Chromium, teste les écrans et les erreurs,
puis contrôle Vite en développement. Les captures de la fenêtre visible vont
sous `runs/m05/captures/`. Chromium vérifie les deux thèmes, les rotations et
les tracés par rapport aux points M03 en émulation mobile et sur ordinateur.
La commande `npm --prefix web run parity` limite la vérification à la compilation
et à la parité. Les 33 cas historiques conservent leur convention de fin et de
récompense. Le moteur courant applique les [règles M01](game.md) avec la limite
de 1 500 pas de M02. Les 674 autres observations proviennent des débuts des
90 scénarios de validation. Pour chaque Q et activation, la tolérance vaut
`1e-5 + 1e-5 × abs(référence)`. L’action doit être identique. Une marge entre
les deux meilleures Q inférieure ou égale à `1e-5` est signalée séparément.
