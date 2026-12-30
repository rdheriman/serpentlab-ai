# SerpentLab AI

Le dépôt réunit le paquet Python `serpentlab`, le simulateur TypeScript sous Vite et une API FastAPI facultative.
Les [décisions de conception](docs/decisions.md) décrivent la grille de jeu prévue.
Le [guide d’entraînement](docs/training.md) détaille les essais courts du DQN sur CPU.
La [fiche de démonstration](docs/interface.md) explique les quatre vues, les contrôles et la vérification de parité.
La [fiche d’intégration](docs/integration.md) décrit les contrôles du paquet statique
et de l’image FastAPI issus du même code. La [publication](docs/deployment.md) exige un lancement manuel sur `main`.

## Installation

Le projet nécessite Git, uv, Python 3.12, Node.js 24 LTS et npm 11.
DVC 3 sert au suivi local des données. Exécuter les commandes depuis la racine.

```sh
uv sync --locked --group export --group api
npm --prefix web ci
```

Si DVC manque, l’installer séparément avec `uv tool install --python 3.12 dvc`.

## Contrôles

```sh
uv run --locked --group export --group api ruff format --check .
uv run --locked --group export --group api ruff check .
uv run --locked --group export --group api pyright
uv run --locked --group export --group api pytest -q
npm --prefix web run typecheck
npm --prefix web test
npm --prefix web run build
dvc status
```

## Développement Web

Lancer `npm --prefix web run dev -- --host 127.0.0.1` et ouvrir l’adresse affichée par Vite.
Arrêter le serveur avec `Ctrl+C`.
