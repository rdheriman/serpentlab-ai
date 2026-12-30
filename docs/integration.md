# Intégration du site et de l’API

Exécuter depuis une copie propre sur Linux x86-64 avec Python 3.12, uv, Node 24, npm 11, Docker et cgroup v2. Utiliser un navigateur Chromium Playwright déjà équipé de ses bibliothèques système. Les cinq jobs de la CI utilisent le même SHA. Python vérifie les tests et la V1, Web assemble le site et Docker construit l’image. Chromium vérifie le paquet et la parité ONNX. L’intégration réunit les résultats et teste ce même paquet avec l’image rechargée avant de publier le bilan.

```sh
bash scripts/check.sh
web/node_modules/.bin/playwright install chromium
SERPENTLAB_SITE="$PWD/runs/m05/site" npm --prefix web run site
docker build -f docker/api.Dockerfile -t serpentlab:m05 .
docker save serpentlab:m05 | gzip -1 > runs/m05/api.tar.gz
sha256sum runs/m05/api.tar.gz | cut -d' ' -f1 > runs/m05/image.sha256
docker load -i runs/m05/api.tar.gz
python3 scripts/integration.py serpentlab:m05
(cd web && node scripts/dev.mjs)
python3 scripts/report.py
```

Le contrôle initial prépare un dossier neuf `runs/m05/site`. Le manifeste `artifacts/m03/v1.sha256` provient des références V1 figées. Les 25 fichiers publics et les sorties ONNX sont vérifiés avant et après compilation. Sur GitHub, les SHA-256 des archives transitent séparément. La CI vérifie les deux archives avant extraction et reteste le site servi en HTTP, sans reconstruction. L’archive Docker et le relevé de parité vérifié par SHA-256 expirent après un jour, le site et le bilan après sept jours.

Le paquet contient `index.html` et le README du Space à sa racine. Sans URL d’API, le jeu chargé fonctionne localement. Les liens et l’API sont facultatifs dans `config.js`. Renseigner les origines exactes autorisées dans `SERPENTLAB_ORIGINS`, séparées par des virgules. Ne placer aucun secret dans le site.

Le contrôle réserve le port local 4173 et publie les ports du conteneur sur la boucle locale. Il mesure 512 Mio, 0,1 CPU, sans swap, avec dix appels à chaud par modèle. Les résultats concernent Docker sur la machine de test. Ils ne préjugent pas de Render.

Le graphe DVC reste indépendant. Dans une copie jetable avec historique Git et sans sorties, exécuter `dvc dag`, `dvc status --json`, `dvc repro --dry prepare`, `dvc repro`, `dvc repro --dry` puis `dvc repro`. La simulation complète exige que le plan existe. Le premier passage produit le pilote de 100 épisodes et son suivi MLflow local. Le second doit laisser le verrou intact. Les jobs CI ne relancent aucune campagne.
