# Moteur en mémoire

Les [trois difficultés](decisions.md) correspondent à `EASY` (`0x1`), `MEDIUM` (`8x1`) et `HARD` (`4x3`). La grille mesure 15 × 15 par défaut. Pour la changer, passer par exemple `board=Board(19, 13)` à `Game`. Les coordonnées `(x, y)` partent du coin supérieur gauche. La tête démarre au centre, face à l’est. Les obstacles fixes évitent le bord et les 5 × 3 cases centrales. Le terrain et les cibles utilisent deux générateurs indépendants initialisés avec la même graine.

```python
from serpentlab.game import Action, Difficulty, Game

game = Game(Difficulty.HARD, seed=9007)
assert game.state.target == (6, 2)
state = game.step(Action.LEFT)
assert state.body[0] == (7, 6) and state.since == 1
assert game.reset(seed=9007).body[0] == (7, 7)
```

À chaque pas, le serpent avance tout droit (0), tourne à gauche (1) ou tourne à droite (2). Il peut entrer dans la case que sa queue libère. Une collecte ajoute un point et une case, puis remet `since` à zéro. La dernière cible donne la victoire. Une collision conserve la dernière position valide et prime sur la limite de 150 déplacements sans collecte.

L’état est immuable. Quand `done` vaut vrai, `end_reason` précise la cause. Une collision ou une victoire active `terminal`, l’inactivité active `timeout`. Il faut alors appeler `reset` pour rejouer.

## Parties simultanées

Créer une instance de `Game` par environnement. Chaque instance conserve sa propre grille et son état de tirage des cibles. Le générateur du terrain est local à chaque initialisation. Les appels à `step` et à `reset` sur une partie laissent les autres intactes, même avec une graine identique.
