from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from serpentlab.game import Action, Board, Difficulty, Game, GameState


@pytest.mark.parametrize("board", [None, Board()])
def test_step_and_reset_leave_identical_peer_untouched(board: Board | None) -> None:
    first = Game(Difficulty.HARD, seed=21, board=board)
    peer = Game(Difficulty.HARD, seed=21, board=board)
    initial = peer.state
    assert first.state == initial
    assert first.state is not initial
    assert first.state.board is not initial.board

    collected = first.step(Action.STRAIGHT)
    assert collected.score == 1 and collected.food_rng != initial.food_rng
    assert peer.state is initial
    first.reset(seed=9007)
    assert peer.state is initial
    assert peer.step(Action.STRAIGHT) == collected


def _play(
    difficulty: Difficulty,
    seed: int,
    board: Board,
    first_action: Action,
    barrier: Barrier | None = None,
) -> list[GameState]:
    game = Game(difficulty, seed, board=board)
    trace = [game.state]
    actions = (first_action,) + (Action.STRAIGHT,) * 31
    for tick, action in enumerate(actions):
        if barrier is not None:
            barrier.wait()
        if game.state.done:
            trace.append(game.reset(seed + tick))
        trace.append(game.step(action))
    return trace


def test_concurrent_games_match_isolated_runs() -> None:
    # Each scenario collects on the first step. Two workers replay the same game.
    hard = (Difficulty.HARD, 21, Board(), Action.STRAIGHT)
    scenarios = (
        hard,
        (Difficulty.MEDIUM, 123, Board(19, 13), Action.LEFT),
        (Difficulty.EASY, 26, Board(6, 4), Action.RIGHT),
        hard,
    )
    expected = [_play(*scenario) for scenario in scenarios]
    assert all(trace[1].score == 1 for trace in expected)
    assert all(any(state.done for state in trace[:-1]) for trace in expected)

    barrier = Barrier(len(scenarios), timeout=10)
    with ThreadPoolExecutor(max_workers=len(scenarios)) as pool:
        runs = [pool.submit(_play, *scenario, barrier) for scenario in scenarios]
    assert [run.result() for run in runs] == expected
