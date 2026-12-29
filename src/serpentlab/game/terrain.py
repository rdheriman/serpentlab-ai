from collections.abc import Collection

from .config import Board, Cell, Difficulty
from .rng import draw, obstacle_seed

_MAX_ATTEMPTS = 32


def _connected(start: Cell, cells: set[Cell]) -> set[Cell]:
    seen = {start}
    pending = [start]
    while pending:
        x, y = pending.pop()
        for neighbor in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if neighbor in cells and neighbor not in seen:
                seen.add(neighbor)
                pending.append(neighbor)
    return seen


def is_accessible(board: Board, obstacles: Collection[Cell]) -> bool:
    """Check orthogonal reachability with the initial neck and tail blocked."""
    head, *rest = board.initial_body
    free = set(board.cells()).difference(obstacles, rest)
    return head in free and _connected(head, free) == free


def validate_terrain(
    board: Board, difficulty: Difficulty, obstacles: Collection[Cell]
) -> None:
    """Validate a flat collection of obstacle cells, including user-made maps."""
    count, length = difficulty.obstacle_spec
    remaining = set(obstacles)
    if len(remaining) != len(obstacles) or len(remaining) != count * length:
        raise ValueError(f"Expected {count * length} distinct obstacle cells")
    for x, y in remaining:
        if (
            type(x) is not int
            or type(y) is not int
            or not board.allows_obstacle((x, y))
        ):
            raise ValueError(f"Invalid obstacle position: {(x, y)}")
        if (x - 1, y + 1) in remaining or (x + 1, y + 1) in remaining:
            raise ValueError("Obstacles must not touch diagonally")

    # A bend would introduce a diagonal pair. Each component must now be a line.
    while remaining:
        segment = _connected(next(iter(remaining)), remaining)
        if len(segment) != length:
            raise ValueError(f"Expected isolated straight segments of length {length}")
        remaining.difference_update(segment)
    if not is_accessible(board, obstacles):
        raise ValueError("Some free cells are unreachable from the initial head")


def _candidates(board: Board, length: int) -> list[tuple[Cell, ...]]:
    directions = ((1, 0), (0, 1)) if length > 1 else ((1, 0),)
    segments: list[tuple[Cell, ...]] = []
    for x, y in board.cells():
        for dx, dy in directions:
            segment = tuple((x + i * dx, y + i * dy) for i in range(length))
            if all(board.allows_obstacle(cell) for cell in segment):
                segments.append(segment)
    return segments


def generate_terrain(
    board: Board, difficulty: Difficulty, seed: int
) -> frozenset[Cell]:
    count, length = difficulty.obstacle_spec
    candidates = _candidates(board, length) if count else []
    rng = obstacle_seed(seed)
    for _ in range(_MAX_ATTEMPTS):
        obstacles: set[Cell] = set()
        blocked: set[Cell] = set()
        for _ in range(count):
            options = [s for s in candidates if blocked.isdisjoint(s)]
            if not options:
                break
            index, rng = draw(rng, len(options))
            segment = options[index]
            obstacles.update(segment)
            blocked.update(
                (x + dx, y + dy)
                for x, y in segment
                for dx in (-1, 0, 1)
                for dy in (-1, 0, 1)
            )
        else:
            try:
                validate_terrain(board, difficulty, obstacles)
            except ValueError:
                continue
            return frozenset(obstacles)

    raise ValueError(
        f"Cannot place {difficulty.value} on {board.width} x {board.height} "
        f"after {_MAX_ATTEMPTS} attempts"
    )
