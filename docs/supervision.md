# Supervision ponctuelle

Depuis la racine, utiliser Python 3.12. La première commande fonctionne sans réseau.
La deuxième contacte les services publics et ouvre Chromium dans des contextes
vierges. Elle nécessite les dépendances Web et le Chromium de Playwright.

```sh
python3 scripts/supervision.py
python3 scripts/supervision.py --public
```

Ouvrir `runs/m07bis/rapport.html` pour les archives ou `runs/m07bis/public/rapport.html`
pour le contrôle public. Le JSON de même nom sert de relevé machine. Les preuves
locales M05 et M06 sont hors Git. Dans un clone sans elles, les contrôles concernés
restent non vérifiés. La V1 du dépôt est nécessaire aux deux commandes.

Le JSON sépare la tête `main` du commit publié `reference.git` (nº 13).
Le verdict `deployment` porte sur le site, le Space et l’API. La révision
Hugging Face et le reçu Render ont leurs propres identifiants.

- **Conforme** exige les versions attendues et le parcours réussi.
- **À examiner** signale des changements non publiés hors documentation et
  outils M07. Ce signal seul ne justifie aucune restauration.
- **Dégradé** indique que le jeu fonctionne et que deux essais API ont échoué.
  Le contrôle de disponibilité est borné à 120 s au total.
- **Bloqué** impose une analyse humaine de la divergence ou du Space inutilisable.
  Examiner la [dernière paire vérifiée](deployment.md) avant toute décision.
- **Non vérifié** indique une preuve absente ou un contrôle non exécuté.
  Une lecture locale ne confirme jamais l’état public actuel.

Si `main` avance, Git doit pouvoir prouver la filiation et comparer les deux
arbres localement. Sans les deux commits, le contrôle reste non vérifié.
La [liste des fichiers admis](../scripts/monitor_main.py) limite les exceptions
pour `public_api.py` et `release.py` aux contenus M07 relus.

Un code de sortie nul valide le périmètre demandé. La commande ne publie rien.
Les 20 comparaisons de validation ne constituent pas un échantillon de latence.
Les chronométrages M06 restent attachés à leur SHA. Les compteurs de
`/metrics` sont propres au processus. Aucun historique de joueur n’est requis.

```sh
.venv/bin/python -m unittest discover -s scripts -p 'test_*.py'
.venv/bin/pyright -p scripts/pyrightconfig.json
```

## Générer une copie de la remise V1

Sur le poste de soutenance, conserver les preuves M05 et M06 et les relevés M07
du pilote, du secours, de l’exemple et du parcours public. Les commandes
suivantes utilisent ces archives hors ligne, Chromium et les outils Poppler.
La fiche reprend le rapport historique M07.

```sh
(cd web && node scripts/delivery.mjs)
python3 scripts/remise.py
(cd runs/m07bis && python3 -m zipfile -e SerpentLab-AI-M07-bis.zip extraction)
(cd runs/m07bis/extraction/delivery && sha256sum --check SHA256SUMS)
(cd web && node scripts/delivery.mjs ../runs/m07bis/extraction/delivery)
```

Ouvrir `runs/m07bis/delivery/index.html` ou `runs/m07bis/fiche-A4.pdf`.
Les preuves de `runs/m07/` restent intactes.

## Paire V2

Les commandes M07 visent la référence historique V1. Pour la V2, placer le manifeste extrait du paquet Actions à côté de son reçu. Depuis un clone disposant de l’historique, lancer ponctuellement `python3 scripts/supervision_v2.py chemin/vers/deployment.json`. Le contrôle distingue main, publication, révision du Space et identité déclarée du déploiement Render. Confirmer séparément cet identifiant dans Render. Un délai de santé ne prouve pas une veille. Aucun sondage récurrent.
