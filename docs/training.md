# Entraînement du DQN

Depuis la racine, installer le groupe `training`, puis lancer les essais séparément.
Le [moteur](game.md) seul reste utilisable sans ce groupe.

```sh
uv sync --locked --group training
uv run --locked --group training python -m serpentlab.training.smoke --envs 1
uv run --locked --group training python -m serpentlab.training.smoke --envs 4
```

Chaque commande crée un modèle neuf et collecte 4 096 transitions en difficulté
moyenne sur une grille de 15 × 15, avec la graine 42 et un fil PyTorch sur CPU.
Après les 1 024 premières transitions, le DQN effectue une mise à jour par groupe
de quatre transitions, soit quatre pas avec un environnement ou un pas avec quatre.
Le taux d’exploration décroît linéairement de 1 à 0,05 sur 300 000 transitions
cumulées. Utiliser `learn_transitions` pour conserver ce compteur entre les appels.

## Épisodes

`SerpentEnv` renvoie 57 valeurs `float32` par observation. Un déplacement ordinaire
vaut −0,002, une collecte +1, victoire comprise, et une collision −1. Une collision
compte dans `info["transitions"]` sans augmenter `info["moves"]`.

Le prototype marque l’inactivité comme une interruption à −0,002. Pour le DQN,
150 déplacements sans collecte terminent l’épisode à −1 (`terminated=True`).
Seul le plafond externe de 1 500 transitions produit `truncated=True`, en conservant
la récompense de l’action. Une fin naturelle reste prioritaire.
Passer `max_transitions=None` pour désactiver ce plafond.

Après une fin, appeler `reset()` sur l’environnement brut. `DummyVecEnv` réinitialise
chaque partie terminée et expose sa dernière observation dans
`infos[i]["terminal_observation"]`.

## Pilote progressif et reprise

Après la synchronisation ci-dessus, choisir un nom inédit. Chaque ligne démarre
un processus distinct. La première exécution s’arrête après le pas qui franchit
50 fins. La reprise vise **100 fins cumulées**. Sans `--pause`, le pilote atteint
directement ce seuil.

```sh
.venv/bin/python -m serpentlab.training.campaign train --name m02c-pilot --pause
.venv/bin/python -m serpentlab.training.campaign inspect --name m02c-pilot
.venv/bin/python -m serpentlab.training.campaign train --name m02c-pilot --resume
.venv/bin/python -m serpentlab.training.campaign inspect --name m02c-pilot
.venv/bin/python -m serpentlab.training.campaign probe --name m02c-pilot
```

`inspect` relit les paramètres et toutes les mesures MLflow dans
`runs/tracking/mlflow.db`, puis les compare à la sauvegarde. Les artefacts JSON
restent dans `runs/tracking/artifacts/`. Aucun serveur n’est nécessaire.
`probe` vérifie un bloc supplémentaire après restauration d’un pilote ayant déjà
effectué des gradients. Il laisse intacts le suivi et les sauvegardes.

Le [profil](../params.yaml) utilise un fil CPU et 32 instances distinctes dans
`DummyVecEnv`. Chaque pas ajoute 32 transitions. Après les 1 024 premières,
Adam effectue huit mises à jour par pas sur des lots de 64. Le réseau cible est
actualisé tous les 32 pas. Le tampon de 50 000 places contient 49 984 transitions
en lignes complètes. Le DQN 57–128–128–3 conserve la décroissance globale de ε.

Les quotas sont mélangés par phase. Chaque nouvelle partie reçoit le scénario
suivant et une graine unique à partir de 100 000. Les 32 parties en cours
expliquent l’écart entre attributions et fins. Après épuisement du plan,
les réinitialisations supplémentaires utilisent le niveau difficile et portent
le marqueur `extra`. Les limites s’appliquent à la fin du pas vectorisé entier.

### Fichiers locaux

Dans `runs/campaigns/<nom>/`, consulter `summary.json`, `episodes.json` et
`history.json`. Le suivi cumulé par difficulté présente les parties terminées
toutes les 100 fins franchies et à l’arrêt. La longueur compte les transitions.
Les cycles finaux exigent trois répétitions du corps, de l’orientation et de la
cible sur une période de 1 à 50. Le débit inclut les validations dans la boucle,
hors démarrage, restauration et écriture finale. Le pic RSS concerne le processus,
la mémoire disponible et le swap concernent la machine.

`Ctrl+C` ou `SIGTERM` demande un arrêt après collecte et optimisation. Les deux
dernières sauvegardes complètes de `checkpoints/` sont publiées atomiquement
toutes les 500 fins et à l’arrêt. Reprendre uniquement ses propres données locales
avec les mêmes paramètres, sources et versions. Les empreintes détectent une
altération accidentelle. Les actions des parties en cours sont rejouées depuis
leurs graines et les observations sont vérifiées avant toute nouvelle collecte.

`generations/` conserve les poids légers. `catalogue.json` associe les jalons aux
compteurs réels. `evaluations.json` contient les validations déterministes hors
apprentissage. Le pilote utilise deux graines par niveau (20 000 et 20 001).
La sélection maximise la moyenne des trois moyennes de score, puis minimise
le taux d’inactivité et départage les égalités par le jalon le plus ancien.

### Reproduction DVC

```sh
dvc dag
dvc repro
dvc status
cmp outputs/pilot/result.json runs/campaigns/m02c-pilot/summary.json
```

`prepare` produit le plan complet dans `outputs/pilot/plan.json`. L’étape `train`
exécute uniquement le pilote continu si nécessaire. Son résumé reproductible
exclut les durées, la mémoire et l’identifiant MLflow. DVC peut remplacer
`outputs/pilot/` sans toucher aux reprises sous `runs/`.

Le profil long exige les deux options explicites `--campaign --confirm-long-run`.
Il s’arrête à 12 000 fins ou 5 000 000 de transitions, au premier seuil atteint.
Les validations utilisent les graines 20 000 à 20 029 par niveau toutes les
1 000 fins et à chaque génération. Les graines 30 000 à 30 099 restent réservées
au test final.
