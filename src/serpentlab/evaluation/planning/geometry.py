"""Project only visible geometry. No randomness, weights or target generation."""

from dataclasses import dataclass
from typing import NamedTuple

from serpentlab.game import Board, Cell, Direction, EndReason, GameState

INACTIVITY = 150
UNREACHABLE = -1


@dataclass(frozen=True, slots=True)
class View:
    board: Board
    obstacles: frozenset[Cell]
    body: tuple[Cell, ...]
    direction: Direction
    target: Cell
    since: int

    @classmethod
    def visible(cls, state: GameState) -> "View":
        if state.done or state.target is None:
            raise ValueError("Expected a live game")
        return cls(
            state.board,
            state.obstacles,
            state.body,
            state.direction,
            state.target,
            state.since,
        )

    def observation_state(self) -> GameState:
        # The V1 encoder requires GameState. Supply a constant placeholder only.
        return GameState(
            self.board,
            self.body,
            self.obstacles,
            self.target,
            0,
            self.direction,
            len(self.body) - len(self.board.initial_body),
            self.since,
        )


class Node(NamedTuple):
    body: tuple[int, ...]
    free: int
    direction: int
    target: int | None
    since: int


class Space(NamedTuple):
    area: int
    exits: int
    tail: bool
    distance: int | None  # None unknown, -1 statically unreachable, 0 collected.


class Grid:
    """One immutable layout per episode. Padding prevents bit row wraparound."""

    def __init__(self, view: View):
        self.stride = view.board.width + 2
        self.deltas = (1, self.stride, -1, -self.stride)
        self.cells = sum(1 << self.index(c) for c in view.board.cells())
        self.floor = self.cells ^ sum(1 << self.index(c) for c in view.obstacles)
        self.capacity = self.floor.bit_count()

    def index(self, cell: Cell) -> int:
        return (cell[1] + 1) * self.stride + cell[0] + 1

    def cell(self, index: int) -> Cell:
        return index % self.stride - 1, index // self.stride - 1

    def node(self, view: View) -> Node:
        body = tuple(map(self.index, view.body))
        occupied = sum(1 << p for p in body)
        return Node(
            body,
            self.floor ^ occupied,
            int(view.direction),
            self.index(view.target),
            view.since,
        )

    def project(self, state: Node, turn: int) -> Node | EndReason:
        """Return a collision or the moved body. A collection hides the new fruit."""
        if state.target is None or state.since >= INACTIVITY:
            raise ValueError("Stop at collection or inactivity")
        direction = (state.direction + (0, -1, 1)[turn]) % 4
        head = state.body[0] + self.deltas[direction]
        bit = 1 << head
        if not bit & self.cells:
            return EndReason.OUT_OF_BOUNDS
        if not bit & self.floor:
            return EndReason.OBSTACLE
        if head == state.target:
            return Node((head, *state.body), state.free ^ bit, direction, None, 0)
        available = state.free | (1 << state.body[-1])
        if not bit & available:
            return EndReason.SELF_COLLISION
        return Node(
            (head, *state.body[:-1]),
            available ^ bit,
            direction,
            state.target,
            state.since + 1,
        )

    def neighbors(self, bits: int) -> int:
        return (bits << 1) | (bits >> 1) | (bits << self.stride) | (bits >> self.stride)

    def exits(self, node: Node) -> int:
        # The neck is occupied, so every open neighbor is a relative action.
        return (
            self.neighbors(1 << node.body[0]) & (node.free | (1 << node.body[-1]))
        ).bit_count()

    def flood(self, node: Node, *, collected: bool = False) -> Space:
        """Bit-parallel BFS with the next vacating tail open, rest of body fixed."""
        tail = 1 << node.body[-1]
        available = node.free | tail
        reached = 1 << node.body[0]
        layer = self.neighbors(reached) & available
        exits = layer.bit_count()
        target = 0 if node.target is None else 1 << node.target
        distance = UNREACHABLE if target else (0 if collected else None)
        depth = 0
        width = self.stride
        while layer:
            depth += 1
            if layer & target:
                distance = depth
                target = 0
            reached |= layer
            available ^= layer
            layer = (
                (layer << 1) | (layer >> 1) | (layer << width) | (layer >> width)
            ) & available
        return Space(reached.bit_count(), exits, bool(reached & tail), distance)

    def manhattan(self, node: Node) -> int:
        if node.target is None:
            return 0
        x, y = self.cell(node.body[0])
        u, v = self.cell(node.target)
        return abs(x - u) + abs(y - v)


def ending(result: Node | EndReason) -> EndReason | None:
    if isinstance(result, EndReason):
        return result
    if result.target is None and not result.free:
        return EndReason.WIN
    if result.since >= INACTIVITY:
        return EndReason.INACTIVITY
    return None
