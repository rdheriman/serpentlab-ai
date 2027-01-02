"""Budgeted depth-first witnesses, with an independent quota per first action."""

from dataclasses import dataclass
from typing import Literal

from .geometry import INACTIVITY, Grid, Node, Space

type Status = Literal["win", "collection", "horizon", "trapped", "budget"]


@dataclass(frozen=True, slots=True)
class Search:
    status: Status
    expanded: int
    depth: int
    tail: bool
    limited: bool = False


def explore(
    grid: Grid, first: Node, space: Space, depth: int, quota: int, late: bool
) -> Search:
    """Root is already counted. A witness suffices, only exhaustion proves a trap."""
    if first.target is None and not first.free:
        return Search("win", 0, 1, False)
    if first.since >= INACTIVITY or not space.exits:
        return Search("trapped", 0, 1, False)
    if first.target is None:
        return Search("collection", 0, 1, space.tail)

    # Follow nearest heads first. Preserve relative action order for ties.
    used = 0
    longest = 1
    witness: Search | None = None
    stack: list[tuple[Node, int]] = [(first, 1)]
    while stack:
        node, ply = stack.pop()
        longest = max(longest, ply)
        if node.since >= INACTIVITY:
            continue
        if node.target is None or ply == depth:
            if not node.free:
                return Search("win", used, ply, False)
            if not grid.exits(node):
                continue
            if node.target is None:
                return Search("collection", used, ply, grid.flood(node).tail)
            if witness is None:
                witness = Search("horizon", used, ply, grid.flood(node).tail)
                # In endgame keep looking for an actual path to the visible fruit.
                if not late or grid.manhattan(first) > depth - 1:
                    return witness
            continue

        children: list[tuple[Node, int]] = []
        for a in range(3):
            if used == quota:
                if witness is not None:
                    return Search("horizon", used, witness.depth, witness.tail, True)
                return Search("budget", used, longest, False, True)
            child = grid.project(node, a)
            if isinstance(child, Node):
                used += 1
                children.append((child, ply + 1))
        children.sort(key=lambda item: grid.manhattan(item[0]))
        stack.extend(reversed(children))

    if witness is not None:
        return Search("horizon", used, witness.depth, witness.tail)
    return Search("trapped", used, longest, False)
