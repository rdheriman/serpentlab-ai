from dataclasses import replace
from typing import cast

import pytest

from serpentlab.game import (
    Action,
    Board,
    Difficulty,
    Direction,
    EndReason,
    Game,
    step,
)


@pytest.mark.parametrize("action", [-1, 3, 99, False, True, 1.0, "1", None])
def test_invalid_action_is_atomic(action: object) -> None:
    game = Game(Difficulty.MEDIUM, seed=7)
    before = game.state
    with pytest.raises(ValueError):
        game.step(cast(int, action))
    assert game.state is before
    assert game.step(0) == step(before, Action.STRAIGHT)


def test_read_only_snapshots() -> None:
    game = Game(Difficulty.HARD, seed=9007)
    initial = game.state
    for obj, field in ((initial, "score"), (initial.board, "width"), (game, "state")):
        with pytest.raises(AttributeError):
            setattr(obj, field, 9)
    assert type(initial.obstacles) is frozenset
    assert type(initial.body) is tuple
    assert all(type(cell) is tuple for cell in initial.body)
    assert type(initial.target) is tuple
    after = game.step(Action.LEFT)
    assert after.obstacles is initial.obstacles
    assert after.direction is Direction.NORTH
    assert initial == Game(Difficulty.HARD, seed=9007).state


@pytest.mark.parametrize(
    "difficulty,seed,moves,reason",
    [
        (Difficulty.EASY, 0, 7, EndReason.OUT_OF_BOUNDS),
        (Difficulty.MEDIUM, 19, 2, EndReason.OBSTACLE),
        (Difficulty.HARD, 5, 2, EndReason.OBSTACLE),
    ],
)
def test_collision_and_reset(
    difficulty: Difficulty, seed: int, moves: int, reason: EndReason
) -> None:
    game = Game(difficulty, seed)
    initial = game.state
    for _ in range(moves):
        assert not game.step(Action.STRAIGHT).done
    before = game.state
    hit = game.step(Action.STRAIGHT)
    assert hit == replace(before, end_reason=reason)
    assert hit.done and hit.terminal and not hit.timeout
    with pytest.raises(RuntimeError):
        game.step(Action.RIGHT)
    assert game.state is hit
    assert game.reset(seed) == initial
    assert not game.step(Action.RIGHT).done


def test_self_collision_takes_priority_over_inactivity() -> None:
    state = replace(
        Game(Difficulty.EASY, 9007).state,
        body=((2, 2), (1, 2), (1, 3), (2, 3), (3, 3)),
        score=2,
        since=149,
    )
    result = step(state, Action.RIGHT)
    assert result == replace(state, end_reason=EndReason.SELF_COLLISION)
    assert result.terminal and not result.timeout


def test_entering_the_vacated_tail() -> None:
    state = replace(
        Game(Difficulty.EASY, 9007).state,
        body=((2, 2), (1, 2), (1, 3), (2, 3)),
        score=1,
    )
    result = step(state, Action.RIGHT)
    assert result == replace(
        state, body=((2, 3), (2, 2), (1, 2), (1, 3)), direction=Direction.SOUTH, since=1
    )


def test_collection_on_move_150_resets_inactivity() -> None:
    state = replace(Game(Difficulty.EASY, 9007).state, target=(8, 7), since=149)
    assert step(state, Action.STRAIGHT) == replace(
        state,
        body=((8, 7), *state.body),
        score=1,
        since=0,
        target=(7, 11),
        food_rng=3267251141,
    )


@pytest.mark.parametrize("difficulty", list(Difficulty))
def test_inactivity_on_exactly_the_150th_move(difficulty: Difficulty) -> None:
    game = Game(difficulty, seed=0)
    for i in range(1, 150):
        current = game.step(Action.RIGHT)
        assert not current.done and current.since == i
    result = game.step(Action.RIGHT)
    assert result.since == 150 and result.end_reason is EndReason.INACTIVITY
    assert result.done and result.timeout and not result.terminal
    with pytest.raises(RuntimeError):
        game.step(Action.STRAIGHT)


@pytest.mark.parametrize("seed", [0, 1, 2, 42, 9007])
def test_complete_games_to_last_target(seed: int) -> None:
    board = Board(6, 4)
    game = Game(Difficulty.EASY, seed, board=board)
    # A cycle visiting every cell, starting east at (3, 2).
    cycle = "SSRRSSSSRSSRSSSSRRSSSLLS"
    turns = {"S": Action.STRAIGHT, "R": Action.RIGHT, "L": Action.LEFT}
    for turn in cycle * 21:
        before = game.state
        result = game.step(turns[turn])
        assert len(set(result.body)) == len(result.body) == 3 + result.score
        if result.done:
            assert result.end_reason is EndReason.WIN
            assert result.terminal and not result.timeout
            assert result.score == 21 and result.since == 0
            assert result.body[0] == before.target
            assert set(result.body) == set(board.cells())
            assert result.target is None and result.food_rng == before.food_rng
            with pytest.raises(RuntimeError):
                game.step(Action.LEFT)
            return
        assert result.target is not None and result.target not in result.body
    pytest.fail("The board should be full within one cycle per target")
