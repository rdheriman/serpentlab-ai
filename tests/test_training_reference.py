import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

from serpentlab.game import Difficulty, Direction, EndReason, Game, GameState, step
from serpentlab.training.environment import outcome
from serpentlab.training.observation import encode
from tests.test_reference import ReferenceCase, Snapshot


class TrainingCase(ReferenceCase):
    obs: list[float]
    reward: float


_PATH = Path(__file__).parent / "fixtures" / "cas_reference.json"
_CASES: list[TrainingCase] = json.loads(_PATH.read_bytes())


def _restore(initial: GameState, data: Snapshot) -> GameState:
    # Rebuild fixed terrain from the original seed, including mid-game cases.
    assert initial.obstacles == {(x, y) for x, y in data["obstacles"]}
    x, y = data["target"]
    return replace(
        initial,
        body=tuple((x, y) for x, y in data["body"]),
        target=(x, y),
        direction=Direction(data["direction"]),
        score=data["score"],
        since=data["since"],
        food_rng=data["food_rng"],
    )


@pytest.mark.parametrize(
    "case", _CASES, ids=[f"{c['layout']}-{c['seed']}-{c['step']}" for c in _CASES]
)
def test_training_reference(case: TrainingCase) -> None:
    initial = Game(Difficulty(case["layout"]), case["seed"]).state
    before = _restore(initial, case["before"])
    expected = np.asarray(case["obs"], dtype=np.float32)
    np.testing.assert_array_equal(encode(before), expected, strict=True)

    after = step(before, case["action"])
    assert replace(after, end_reason=None) == _restore(initial, case["after"])
    result = outcome(before, after, at_limit=False)
    if case["timeout"]:
        assert not case["terminal"] and case["reward"] == -0.002
        assert after.end_reason is EndReason.INACTIVITY and after.since == 150
        assert result == (-1.0, True, False)
    else:
        assert result == (case["reward"], case["terminal"], False)
