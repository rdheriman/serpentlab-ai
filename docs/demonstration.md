# Démonstration en trois minutes

Avant la séance, ouvrir le [Space](https://huggingface.co/spaces/rdherimanana/serpentlab-ai)
et [Swagger](https://serpentlab-api-91vi.onrender.com/docs). Prévoir le temps du
réveil de l’API gratuite. Garder le rapport et les captures hors ligne à portée de main.
La requête JSON jointe illustre une autre scène, en facile au pas 748.

| Durée | Geste et message |
|---|---|
| 0 à 30 s | Montrer le schéma et les six jobs du [lancement nº 13](https://github.com/rdheriman/serpentlab-ai/actions/runs/52720357110). Le pilote DVC de 100 épisodes sert à vérifier la chaîne. La campagne V1 compte 12 002 épisodes. |
| 30 à 85 s | Dans Observer, choisir Contournement, G11000, moyen, graine 20 000. Montrer les 173 pas joués et le choix du pas 174, tout droit vers l’ouest. En pause, vérifier avec l’API et ouvrir les trois Q. En cas de délai, réessayer en pause. |
| 85 à 115 s | Lancer la lecture, puis montrer Jouer et le contrôle au clavier. L’inférence ONNX reste dans le navigateur. Le client transmet l’identifiant du modèle et les 57 valeurs. |
| 115 à 155 s | Dans Comparer, séparer validation et test. G11000 a été choisi avant le test. Lire l’écart de 1,78 pomme et les 258 collisions corporelles, puis ouvrir Apprentissage. Une campagne ne permet pas d’isoler l’effet du curriculum. |
| 155 à 180 s | Montrer le rapport, la parité sur 20 cas et les temps de réponse. Le choix de revenir à une version précédente appartient à l’équipe. |

## Secours sans Internet

Sur le poste de soutenance avec Docker et les archives M06 vérifiées, exécuter
`python3 runs/m06/demo/lancer.py`. Ouvrir http://127.0.0.1:4173/ et arrêter avec
Ctrl+C. L’image est chargée depuis l’archive si nécessaire. L’API locale écoute sur
127.0.0.1:8000. Les archives restent locales et ne font pas partie de la remise.

Si seul le site est nécessaire, préparer le build avant la séance avec
`npm --prefix web run build`, puis utiliser
`npm --prefix web run preview -- --host 127.0.0.1 --port 4173` à la place du secours
Docker. La configuration par défaut de ce build est autonome.
