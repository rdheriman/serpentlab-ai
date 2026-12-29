from dataclasses import replace

from .config import Board, Cell, Difficulty
from .rng import draw, food_seed
from .state import Action, Direction, EndReason, GameState
from .terrain import generate_terrain

_OFFSETS = ((1, 0), (0, 1), (-1, 0), (0, -1))
_TURNS = (0, -1, 1)  # Straight, left, right in Action order.
_INACTIVITY_LIMIT = 150


def _place_target(
    board: Board, body: tuple[Cell, ...], obstacles: frozenset[Cell], rng: int
) -> tuple[Cell | None, int]:
    occupied = obstacles.union(body)
    free = [cell for cell in board.cells() if cell not in occupied]
    if not free:
        return None, rng
    index, rng = draw(rng, len(free))
    return free[index], rng


def step(state: GameState, action: int) -> GameState:
    """Apply one relative turn and move, leaving the input snapshot intact."""
    if state.done:
        raise RuntimeError("The game is over, reset before taking another action")
    if type(action) is not int and not isinstance(action, Action):
        raise ValueError("Expected an integer action: 0, 1 or 2")
    direction = Direction((state.direction + _TURNS[Action(action)]) % 4)
    dx, dy = _OFFSETS[direction]
    x, y = state.body[0]
    head = (x + dx, y + dy)

    # Keep the last legal position on collision, even at the inactivity limit.
    if not state.board.contains(head):
        return replace(state, end_reason=EndReason.OUT_OF_BOUNDS)
    if head in state.obstacles:
        return replace(state, end_reason=EndReason.OBSTACLE)
    collected = head == state.target
    retained = state.body if collected else state.body[:-1]
    if head in retained:
        return replace(state, end_reason=EndReason.SELF_COLLISION)

    body = (head, *retained)
    if collected:
        target, rng = _place_target(state.board, body, state.obstacles, state.food_rng)
        return replace(
            state,
            direction=direction,
            body=body,
            score=state.score + 1,
            since=0,
            target=target,
            food_rng=rng,
            end_reason=EndReason.WIN if target is None else None,
        )
    since = state.since + 1
    return replace(
        state,
        direction=direction,
        body=body,
        since=since,
        end_reason=EndReason.INACTIVITY if since >= _INACTIVITY_LIMIT else None,
    )


class Game:
    """One independent game per player or simulation, with immutable snapshots."""

    def __init__(
        self, difficulty: Difficulty, seed: int, *, board: Board | None = None
    ) -> None:
        self._difficulty = Difficulty(difficulty)
        self._board = Board() if board is None else replace(board)
        self.reset(seed)

    @property
    def state(self) -> GameState:
        return self._state

    def reset(self, seed: int) -> GameState:
        if type(seed) is not int:
            raise TypeError("The seed must be an integer")
        obstacles = generate_terrain(self._board, self._difficulty, seed)
        body = self._board.initial_body
        target, rng = _place_target(self._board, body, obstacles, food_seed(seed))
        self._state = GameState(self._board, body, obstacles, target, rng)
        return self._state

    def step(self, action: int) -> GameState:
        self._state = step(self._state, action)
        return self._state
