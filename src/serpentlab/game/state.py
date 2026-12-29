from dataclasses import dataclass
from enum import IntEnum, StrEnum

from .config import Board, Cell


class Direction(IntEnum):
    EAST = 0
    SOUTH = 1
    WEST = 2
    NORTH = 3


class Action(IntEnum):
    STRAIGHT = 0
    LEFT = 1
    RIGHT = 2


class EndReason(StrEnum):
    OUT_OF_BOUNDS = "out_of_bounds"
    OBSTACLE = "obstacle"
    SELF_COLLISION = "self_collision"
    WIN = "win"
    INACTIVITY = "inactivity"


@dataclass(frozen=True, slots=True)
class GameState:
    board: Board
    body: tuple[Cell, ...]
    obstacles: frozenset[Cell]
    target: Cell | None
    food_rng: int
    direction: Direction = Direction.EAST
    score: int = 0
    since: int = 0
    end_reason: EndReason | None = None

    @property
    def done(self) -> bool:
        return self.end_reason is not None

    @property
    def timeout(self) -> bool:
        return self.end_reason is EndReason.INACTIVITY

    @property
    def terminal(self) -> bool:
        return self.done and not self.timeout
