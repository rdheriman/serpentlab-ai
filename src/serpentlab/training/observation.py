import numpy as np
from numpy.typing import NDArray

from serpentlab.game import GameState

type Observation = NDArray[np.float32]
OBSERVATION_SIZE = 57


def encode(state: GameState) -> Observation:
    """Encode a fresh, north-up view and the eight global features."""
    features = np.zeros(OBSERVATION_SIZE, dtype=np.float32)
    hx, hy = state.body[0]
    blocked = state.obstacles.union(state.body[1:])
    for row in range(7):
        for col in range(7):
            cell = (hx + col - 3, hy + row - 3)
            if not state.board.contains(cell) or cell in blocked:
                features[7 * row + col] = -1
            elif cell == state.target:
                features[7 * row + col] = 1

    features[49 + state.direction] = 1
    if state.target is not None:
        x, y = state.target
        features[53] = (x - hx) / state.board.width
        features[54] = (y - hy) / state.board.height
    features[55] = len(state.body) / (state.board.width * state.board.height)
    features[56] = state.since / 150
    return features
