# Comparer les configurations du DQN

Depuis la racine, conserver le groupe CPU verrouillé dans `.venv`. Le lanceur
utilise directement le Python de chaque environnement et fixe les fils de calcul à un.

```sh
uv sync --locked --group training
```

## Environnement CUDA séparé

Sur ce poste Linux, les roues PyPI déjà en cache fournissent PyTorch 2.8.0+cu128.
Pour créer `.venv-cuda` une seule fois, sans appliquer la source CPU du projet,
utiliser les commandes suivantes.

```sh
uv venv --python 3.12 .venv-cuda
uv pip install --offline --no-sources --python .venv-cuda/bin/python -e . 'torch==2.8.0' 'gymnasium==1.2.3' 'stable-baselines3==2.7.1' 'numpy==2.6.0'
```

Ne pas lancer `uv sync` sur cet environnement. Le processus CUDA vérifie un calcul
synchronisé et le périphérique des poids avant de mesurer.

## Exécution

Choisir un nouveau chemin de sortie pour chaque lancement. Le premier exemple
mesure une ligne. Le second lance la matrice, les confirmations puis les lots
CUDA supplémentaires. Omettre `--extra-batches` pour conserver le seul lot de 64.

```sh
.venv/bin/python -m serpentlab.training.benchmark --device cpu --envs 8 --seed 42 --output results/ligne.json
.venv/bin/python -m serpentlab.training.benchmark --series --extra-batches --output results/m02b.json
```

Chaque ligne démarre un processus neuf. Sur la grille moyenne de 15 × 15, la
chauffe de 4 096 transitions précède deux fenêtres de 16 384 transitions chacune.
Le modèle, le tampon et les compteurs sont conservés. A suit l’exploration
normale. B fixe ε à 0,05 pour mesurer le coût de prédictions fréquentes.
Le réseau cible est actualisé toutes les 1 024 transitions pour respecter un
intervalle entier en pas vectorisés. L’entraînement standard conserve 1 000.

Le JSON local est actualisé après chaque essai. Comparer les médianes des
débits B à lot égal, puis les plages de variation, les débits A et la mémoire.
Le temps estimé en secondes vaut le nombre de transitions divisé par le débit.
Le score et la dernière perte ne mesurent pas la vitesse.

Le pic RSS concerne le processus. La mémoire disponible, les échanges de pages
et la VRAM NVIDIA concernent le poste entier. Les échantillons Linux sont pris
environ chaque seconde, la VRAM toutes les deux secondes. Les pics PyTorch
mesurent séparément les allocations et les réservations du processus CUDA.
