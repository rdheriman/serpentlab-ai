"""Pure V1 + three visible one-step projections. No action selection."""

import numpy as np

from serpentlab.evaluation.planning.geometry import Grid, Node, View
from serpentlab.game import GameState
from serpentlab.training.observation import Observation, encode


def observe(state: GameState, grid: Grid | None = None, width: int = 72) -> Observation:
    base = encode(state)
    if width == 57:
        return base
    if width != 72:
        raise ValueError("Expected 57 or 72")
    result = np.zeros(72, dtype=np.float32)
    result[:57] = base
    result[61::5] = -1
    if state.done:
        return result
    view = View.visible(state)
    grid = grid or Grid(view)
    node = grid.node(view)
    capacity = grid.capacity
    for a in range(3):
        s = grid.project(node, a)
        if not isinstance(s, Node):
            continue
        i = 57 + 5 * a
        result[i] = 1
        if not s.free:
            result[i + 2] = 1
            result[i + 4] = 0
            continue
        space = grid.flood(s, collected=s.target is None)
        result[i + 1] = space.exits / 3 if s.since < 150 else 0
        result[i + 2] = space.area / capacity
        result[i + 3] = space.tail
        if space.distance is not None and space.distance >= 0:
            result[i + 4] = space.distance / capacity
        elif space.distance is not None:
            result[i + 4] = -0.5
    return result
