from collections.abc import Iterator
from dataclasses import dataclass
from enum import StrEnum

type Cell = tuple[int, int]


class Difficulty(StrEnum):
    EASY = "0x1"
    MEDIUM = "8x1"
    HARD = "4x3"

    @property
    def obstacle_spec(self) -> tuple[int, int]:
        """Number of separate objects and cells per straight segment."""
        match self:
            case Difficulty.EASY:
                return 0, 1
            case Difficulty.MEDIUM:
                return 8, 1
            case Difficulty.HARD:
                return 4, 3


@dataclass(frozen=True, slots=True)
class Board:
    width: int = 15
    height: int = 15

    def __post_init__(self) -> None:
        if type(self.width) is not int or type(self.height) is not int:
            raise TypeError("Board dimensions must be integers")
        if self.width < 5 or self.height < 3:
            raise ValueError("The central 5 x 3 area must fit on the board")

    @property
    def initial_body(self) -> tuple[Cell, ...]:
        x, y = self.width // 2, self.height // 2
        return (x, y), (x - 1, y), (x - 2, y)

    def contains(self, cell: Cell) -> bool:
        x, y = cell
        return 0 <= x < self.width and 0 <= y < self.height

    def cells(self) -> Iterator[Cell]:
        for y in range(self.height):
            for x in range(self.width):
                yield x, y

    def allows_obstacle(self, cell: Cell) -> bool:
        x, y = cell
        return (
            0 < x < self.width - 1
            and 0 < y < self.height - 1
            and (abs(x - self.width // 2) > 2 or abs(y - self.height // 2) > 1)
        )
