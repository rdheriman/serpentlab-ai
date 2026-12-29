from collections.abc import Collection

import pytest

from serpentlab.game import (
    Board,
    Cell,
    Difficulty,
    Direction,
    Game,
    is_accessible,
    terrain,
    validate_terrain,
)
from serpentlab.game.rng import food_seed, obstacle_seed


def _check_segments(obstacles: frozenset[Cell], count: int, length: int) -> None:
    remaining = set(obstacles)
    for _ in range(count):
        x, y = min(remaining)
        horizontal = {(x + i, y) for i in range(length)}
        vertical = {(x, y + i) for i in range(length)}
        segment = horizontal if horizontal <= remaining else vertical
        assert segment <= remaining
        remaining -= segment
        for a, b in segment:
            assert all(max(abs(a - u), abs(b - v)) > 1 for u, v in remaining)
    assert not remaining


@pytest.mark.parametrize("seed", range(11000, 11100))
@pytest.mark.parametrize("width,height", [(15, 15), (19, 13)])
@pytest.mark.parametrize(
    "difficulty,count,length",
    [(Difficulty.EASY, 0, 1), (Difficulty.MEDIUM, 8, 1), (Difficulty.HARD, 4, 3)],
)
def test_generated_start(
    difficulty: Difficulty, count: int, length: int, width: int, height: int, seed: int
) -> None:
    board = Board(width, height)
    state = Game(difficulty, seed, board=board).state
    assert state == Game(difficulty, seed, board=board).state
    cx, cy = width // 2, height // 2
    assert state.body == ((cx, cy), (cx - 1, cy), (cx - 2, cy))
    assert state.direction is Direction.EAST
    assert state.score == state.since == 0
    assert not state.done
    assert len(state.obstacles) == count * length
    for x, y in state.obstacles:
        assert 1 <= x <= width - 2 and 1 <= y <= height - 2
        assert abs(x - cx) > 2 or abs(y - cy) > 1
    _check_segments(state.obstacles, count, length)
    validate_terrain(board, difficulty, state.obstacles)

    # Remove cells as they are reached, keeping the initial body blocked.
    unseen = {(x, y) for x in range(width) for y in range(height)}
    unseen.difference_update(state.obstacles, state.body)
    assert state.target in unseen
    frontier = {state.body[0]}
    while frontier:
        x, y = frontier.pop()
        neighbors = {(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)}
        frontier.update(unseen & neighbors)
        unseen -= neighbors
    assert not unseen


@pytest.mark.parametrize("width,height", [(4, 15), (15, 2), (0, 0), (-1, 10)])
def test_board_must_fit_the_start_area(width: int, height: int) -> None:
    with pytest.raises(ValueError, match="5 x 3"):
        Board(width, height)


def test_impossible_layout() -> None:
    with pytest.raises(ValueError, match="4x3.*5 x 3.*32 attempts"):
        Game(Difficulty.HARD, 0, board=Board(5, 3))


def test_placement_attempt_limit_and_rng_continuity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    attempts: list[frozenset[Cell]] = []

    def reject(board: Board, obstacles: Collection[Cell]) -> bool:
        attempts.append(frozenset(obstacles))
        return False

    monkeypatch.setattr(terrain, "is_accessible", reject)
    with pytest.raises(ValueError, match="32 attempts"):
        Game(Difficulty.MEDIUM, 123)
    assert len(attempts) == 32
    assert attempts[0] != attempts[1]


def test_access_requires_orthogonal_paths_around_the_body() -> None:
    board = Board(9, 7)
    # The gap in the barrier is occupied by the neck.
    barrier = {(3, y) for y in range(7) if y != 3}
    assert not is_accessible(board, barrier)
    assert is_accessible(board, barrier - {(3, 1)})
    assert not is_accessible(board, {(0, 1), (1, 0)})


@pytest.mark.parametrize(
    "invalid",
    [(0, 4), (14, 4), (2, 0), (2, 14), (-1, 5), (5, 6), (9, 8), (1, 1), (2, 1), (2, 2)],
)
def test_editor_rejects_illegal_singletons(invalid: Cell) -> None:
    others = [(1, 1), (4, 1), (7, 1), (10, 1), (1, 4), (4, 4), (7, 4)]
    validate_terrain(Board(), Difficulty.MEDIUM, [*others, (10, 4)])
    with pytest.raises(ValueError):
        validate_terrain(Board(), Difficulty.MEDIUM, [*others, invalid])


def test_editor_rejects_bent_or_joined_walls() -> None:
    walls = [(x, y) for x in (1, 2, 3) for y in (1, 4, 7)]
    validate_terrain(Board(), Difficulty.HARD, [*walls, (1, 10), (2, 10), (3, 10)])
    for extra in ([(1, 10), (2, 10), (2, 11)], [(4, 7), (5, 10), (6, 10)]):
        with pytest.raises(ValueError):
            validate_terrain(Board(), Difficulty.HARD, walls + extra)


def test_streams_use_nonzero_unsigned_32_bit_states() -> None:
    assert obstacle_seed(1952021129) == 1
    assert food_seed(1855047853) == 1
    for difficulty in Difficulty:
        assert Game(difficulty, -1).state == Game(difficulty, 0xFFFFFFFF).state
    assert len({Game(d, 42).state.food_rng for d in Difficulty}) == 1
