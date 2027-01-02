# SerpentLab AI

[Space Hugging Face](https://huggingface.co/spaces/rdherimanana/serpentlab-ai) ·
[Jouer](https://rdherimanana-serpentlab-ai.static.hf.space/) ·
[Swagger](https://serpentlab-api-91vi.onrender.com/docs) ·
[Pipeline complet nº 13](https://github.com/rdheriman/serpentlab-ai/actions/runs/52720357110)

**Version en ligne** · Le [manifeste du site](https://rdherimanana-serpentlab-ai.static.hf.space/release.json) indique le commit servi et le lien du pipeline. Le lancement nº 13 correspond à la V1. La [V2](docs/v2.md) reste candidate jusqu’à la vérification du même SHA sur le site et dans la [santé de l’API](https://serpentlab-api-91vi.onrender.com/health). La fusion seule ne publie rien.

Le dépôt réunit le paquet Python `serpentlab`, le simulateur TypeScript sous Vite et une API FastAPI facultative.
Les [décisions de conception](docs/decisions.md) décrivent la grille de jeu prévue.
Le [guide d’entraînement](docs/training.md) détaille les essais courts du DQN sur CPU.
La [fiche de démonstration](docs/interface.md) explique les quatre vues, les contrôles et la vérification de parité.
La [fiche d’intégration](docs/integration.md) décrit les contrôles du paquet statique
et de l’image FastAPI issus du même code. Les push et les pull requests vers
`main` lancent cinq contrôles sans publier. Ils incluent la construction
du paquet Web et de l’image Docker. Sur demande manuelle depuis `main`, le
sixième job de [publication protégée](docs/deployment.md) attend ces cinq succès,
vérifie l’API Render puis publie le paquet testé sur le Space.

[Architecture](docs/architecture.svg) · [Supervision à la demande](docs/supervision.md) ·
[Démonstration en trois minutes](docs/demonstration.md)

## Essayer une prédiction

Depuis la racine, envoyer l’identifiant du modèle et les 57 valeurs de la
[fixture publique](artifacts/m03/v1/prediction.json)
au point d’entrée [POST /predict](https://serpentlab-api-91vi.onrender.com/docs).

```sh
python3 -c 'import json; x=json.load(open("artifacts/m03/v1/prediction.json")); print(json.dumps({k:x[k] for k in ("model_id","observation")}))' |
  curl --fail --silent --show-error --max-time 120 -H 'Content-Type: application/json' \
    --data-binary @- https://serpentlab-api-91vi.onrender.com/predict
```

La scène facile au pas 748 donne `best-11000`, action `2` (droite) et trois Q
proches de −3,667873, −2,142097 et −1,568448. La scène d’ouverture du jeu
est différente. En niveau moyen, après 173 pas joués, le modèle choisit
tout droit vers l’ouest pour le pas 174.
Le navigateur calcule localement. Si l’API est en veille, réessayer en pause.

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
