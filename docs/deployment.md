# Publication contrôlée

Les PR et les push vers main lancent cinq contrôles. Python vérifie modèles et contrats. Le Web et Docker construisent leurs paquets. Chromium vérifie le site et la parité. FastAPI teste cette archive et cette image avant le sixième job protégé.

## Passage de V1 à V2

1. Vérifier le SHA de main, les deux origines, le Space Static public et le service Render Free existant à Francfort. Conserver une instance, un worker, `PORT`, `/health`, `docker/api.Dockerfile` et le contexte racine. Garder le déploiement automatique et la synchronisation du Blueprint désactivés. Vérifier `SERPENTLAB_ORIGINS` sur l’origine directe du Space.
2. Archiver et essayer la paire V1 du lancement nº 13. Vérifier les quotas du mois, la marge pour restaurer et le blocage des dépassements. Suspendre toute publication en cas d’incertitude sur son coût.
3. Réserver `production` à main. Vérifier les noms des secrets `HF_TOKEN` et `RENDER_DEPLOY_HOOK_URL` et leurs périmètres respectifs. Contrôler les variables du dépôt contre [les destinations autorisées](../scripts/release.py). Le parent attendu est la révision V1 et le mode est `paired`.
4. Sans opération concurrente, autoriser temporairement ce seul SHA par `M06_FREE_SHA`. Lancer une fois `gh workflow run ci.yml --ref main -f publish=true`. Vérifier SHA et exécution, suivre ses cinq contrôles puis la publication. Retirer uniquement sa propre autorisation dès sa prise en compte.
5. Le job vérifie l’archive et le parent, appelle le hook avec une seule référence, puis teste les deux contrats et le navigateur V1. Après relecture de main et du parent, il publie les fichiers gérés en un commit conditionnel. Vérifier l’application directe, l’iframe et le service réellement actif. Archiver localement le reçu et les artefacts sous un jour.

## Incident

Après une réponse incertaine, relever les identifiants distants avant toute action. Garder une paire V1 saine, même avec une API V2 compatible. Si le site V2 est défectueux, restaurer les seuls fichiers gérés depuis l’archive vérifiée dans un nouveau commit conditionnel. Conserver le serveur compatible pendant la transition. Restaurer ensuite l’API si nécessaire depuis l’image précédente ou son SHA vérifié, dans la marge gratuite réservée. Respecter tout changement tiers. Vérifier les deux accès et une prédiction puis conserver un reçu distinct.
