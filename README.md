# SerpentLab AI

Le dépôt réunit le paquet Python `serpentlab` et la page d’accueil TypeScript sous Vite.
Les [décisions de conception](docs/decisions.md) décrivent la grille de jeu prévue.

## Installation

Le projet nécessite Git, uv, Python 3.12, Node.js 24 LTS et npm 11.
DVC 3 sert au suivi local des données. Exécuter les commandes depuis la racine.

```sh
uv sync --locked
npm --prefix web ci
```

Si DVC manque, l’installer séparément avec `uv tool install --python 3.12 dvc`.

## Contrôles

```sh
uv run --locked ruff format --check .
uv run --locked ruff check .
uv run --locked pyright
uv run --locked pytest -q
npm --prefix web run typecheck
npm --prefix web run build
dvc status
```

## Développement Web

Lancer `npm --prefix web run dev -- --host 127.0.0.1` et ouvrir l’adresse affichée par Vite.
Arrêter le serveur avec `Ctrl+C`.
