# Publication contrôlée

Les push et les pull requests exécutent les cinq contrôles sans publier. Utiliser un seul [Space Static](https://huggingface.co/spaces/rdherimanana/serpentlab-ai) et un seul service Web Render Free sur `main`, contexte racine, `docker/api.Dockerfile`, `/health`, sans disque, base ni déploiement automatique. Le conteneur respecte `PORT` et écoute sur `0.0.0.0` avec un worker. Régler `SERPENTLAB_ORIGINS` sur l’origine réelle de l’iframe, `https://rdherimanana-serpentlab-ai.static.hf.space`.

Le [Blueprint](../render.yaml) décrit le service unique. Pour une première création, valider avec `render blueprints validate render.yaml`, désactiver la synchronisation automatique du Blueprint et contrôler le plan avant approbation. Relever séparément la première construction. Ne pas recréer un service existant.

1. Contrôler propriétaire, révision et contenu du Space. Vérifier le service lié, les quotas disponibles et l’absence de dépassement facturable. En cas de doute, suspendre la publication.
2. Dans GitHub, limiter `production` à la branche `main`. Le propriétaire y saisit `HF_TOKEN` limité au Space et `RENDER_DEPLOY_HOOK_URL`. Renseigner les variables publiques du dépôt `HF_SPACE`, `SPACE_ORIGIN`, `SPACE_PARENT` (révision actuelle), `API_ORIGIN`, `RENDER_SERVICE_ID` et `M06_MODE=paired`. Réserver `standalone` au premier lancement sans Render gratuit, avec les deux paramètres Render vides.
3. Après vérification des quotas, régler `M06_FREE_SHA` sur le SHA intégral de `main`. Lancer une seule fois `gh workflow run ci.yml --ref main -f publish=true`. Suivre `gh run watch ID --exit-status`. Les cinq contrôles portent sur cette révision. Le job protégé vérifie l’archive, attend la bonne révision Render et une prédiction conforme avant de remplacer les fichiers gérés du Space en un commit.
4. Archiver hors Git les artefacts `site-<SHA>` et `publication-<SHA>` avant expiration. Garder `deployment.json`, `release.json` et `config.js`. Retirer la validation `M06_FREE_SHA` après le lancement. Ne jamais relancer un hook après une réponse ambiguë sans consulter l’état du service.

## Vérification et retour arrière

Avec les variables publiques et `GITHUB_SHA` du reçu, lancer `python3 scripts/public_api.py` pour mesurer la disponibilité et vingt prédictions chaudes. Pour distinguer un réveil, vérifier d’abord la veille sur Render. Exécuter `(cd web && node scripts/public.mjs && SERPENTLAB_PUBLIC="$SPACE_ORIGIN" node scripts/screens.mjs)` sans serveur local. Les outils écrivent dans `runs/m06/`.

En cas d’échec, contrôler le dernier reçu valide. Vérifier hors ligne le SHA-256 du paquet, ses fichiers contre `release.json` et la V1 contre `artifacts/m03/v1.sha256`. Après contrôle du budget, restaurer sur Render le commit Git correspondant si nécessaire. Vérifier révision et prédiction avant de rétablir le Space par un nouveau commit des seuls fichiers gérés de la révision conservée. Ne pas réécrire l’historique. Refaire la recette anonyme et conserver le nouveau reçu. Pour la démonstration locale, suivre [la fiche d’intégration](integration.md) dans une copie propre.
