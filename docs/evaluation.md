# Évaluation hors ligne de la V1

Depuis la racine, utiliser Python 3.12 et indiquer le chemin de la référence locale.
Le groupe `export` inclut `training` et `inference`. Pour prédire uniquement,
le groupe `inference` suffit avec NumPy et ONNX Runtime CPU.

```sh
export OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 NUMEXPR_NUM_THREADS=1
export MLFLOW_ENABLE_TELEMETRY=false MLFLOW_DISABLE_AGENT_HINT=1
uv sync --locked --group export
.venv/bin/python -m serpentlab.evaluation export --reference "$HOME/Téléchargements/M03/serpentlab_24000.onnx"
.venv/bin/python -m serpentlab.evaluation validate
.venv/bin/python -m serpentlab.evaluation freeze
.venv/bin/python -m serpentlab.evaluation final
.venv/bin/python -m serpentlab.evaluation track
```

Chaque commande utilise un nouveau processus. `export` contrôle la campagne
`m02d-01`, produit les graphes et calcule les sorties PyTorch de référence.
`validate` compare les Q et les activations avec `atol=rtol=1e-5`, exige les mêmes
actions, puis rejoue les deux modèles sur les 90 cas de validation. Les traces
M02-D permettent de comparer les scores par graine et les motifs de fin agrégés.

`freeze` fige les empreintes et le protocole sous `runs/m03/v1/`. Le modèle
principal est choisi sur validation, à poids égal entre niveaux, puis selon
l’inactivité et l’ancienneté. `final` exige ce manifeste, réutilise les lots
existants et refuse les résultats incompatibles. Les graines 30 000 à 30 099
sont réservées à la V1. Prévoir un autre lot indépendant pour toute V2 ajustée
après lecture des résultats. `track` relit les métriques dans l’expérience
SQLite locale `SerpentLab-M03`. Ces étapes restent hors de la chaîne DVC du pilote.

## Données du navigateur

Dans `artifacts/m03/v1/`, résoudre les chemins relativement à `catalogue.json`.
Les alias `best` et `last` pointent vers des identifiants uniques. Entrée
`obs` float32 de forme [1, 57]. Lire la sortie indiquée par `q_output`, puis
prendre le premier maximum parmi tout droit, gauche et droite. La variante
d’inspection fournit en plus les deux sorties ReLU de forme [1, 128].

`training.json` garde les relevés cumulés et les frontières d’attribution.
`validation.json` et `final.json` séparent la sélection du test. Les pas de
`examples.json` commencent à 1. Une action alternative peut éviter la collision
immédiate sans assurer la survie. Le taux de boucles exige trois répétitions
finales du corps, de la direction et de la cible, pour une période de 1 à 50.
Le bootstrap rééchantillonne ensemble les deux modèles et les trois niveaux
d’une même graine. Il mesure la variabilité entre scénarios de cette campagne.
