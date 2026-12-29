import json
from dataclasses import replace
from pathlib import Path
from typing import TypedDict

import pytest

from serpentlab.game import Board, Difficulty, Direction, Game, GameState, step


class Snapshot(TypedDict):
    body: list[list[int]]
    obstacles: list[list[int]]
    target: list[int]
    direction: int
    score: int
    since: int
    food_rng: int


class ReferenceCase(TypedDict):
    layout: str
    seed: int
    step: int
    before: Snapshot
    action: int
    after: Snapshot
    terminal: bool
    timeout: bool


_PATH = Path(__file__).parent / "fixtures" / "cas_reference.json"
_CASES: list[ReferenceCase] = json.loads(_PATH.read_bytes())
_STARTS = [case for case in _CASES if case["step"] == 0]


def _snapshot(data: Snapshot) -> GameState:
    x, y = data["target"]
    return GameState(
        board=Board(),
        body=tuple((x, y) for x, y in data["body"]),
        obstacles=frozenset((x, y) for x, y in data["obstacles"]),
        target=(x, y),
        direction=Direction(data["direction"]),
        score=data["score"],
        since=data["since"],
        food_rng=data["food_rng"],
    )


def test_reference_coverage() -> None:
    assert len(_CASES) == 33
    assert len(_STARTS) == 3
    assert {Difficulty(case["layout"]) for case in _STARTS} == set(Difficulty)


@pytest.mark.parametrize("case", _STARTS, ids=[c["layout"] for c in _STARTS])
def test_reference_start(case: ReferenceCase) -> None:
    game = Game(Difficulty(case["layout"]), case["seed"])
    assert game.state == _snapshot(case["before"])


@pytest.mark.parametrize(
    "case",
    _CASES,
    ids=[f"{c['layout']}-{c['seed']}-{c['step']}" for c in _CASES],
)
def test_reference_transition(case: ReferenceCase) -> None:
    result = step(_snapshot(case["before"]), case["action"])
    assert replace(result, end_reason=None) == _snapshot(case["after"])
    assert result.terminal is case["terminal"]
    assert result.timeout is case["timeout"]
    assert result.done is (case["terminal"] or case["timeout"])
