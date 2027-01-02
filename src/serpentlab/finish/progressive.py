"""Adaptive priorities over visible, ordered-body projections."""

from serpentlab.evaluation.planning.geometry import Grid, Node, View
from serpentlab.evaluation.planning.policy import (
    Agent,
    Decision,
    Network,
    Option,
    Values,
)
from serpentlab.evaluation.planning.search import explore

from .budgets import BUDGETS, THRESHOLDS


def phase(length: int, capacity: int) -> int:
    return sum(100 * length >= p * capacity for p in THRESHOLDS)


def budget(length: int, capacity: int, equal: bool) -> int:
    if equal:
        return 384 if 4 * length >= 3 * capacity else 96
    return BUDGETS[phase(length, capacity)]


def release(grid: Grid, s: Node, span: int) -> float:
    """Optimistic connectivity after tail cells vacate, never a survival proof."""
    open_cells = s.free
    for cell in s.body[-span:]:
        open_cells |= 1 << cell
    reached = 1 << s.body[0]
    frontier = grid.neighbors(reached) & open_cells
    while frontier:
        reached |= frontier
        frontier = grid.neighbors(frontier) & open_cells & ~reached
    return reached.bit_count() / (open_cells.bit_count() + 1)


class Progressive(Agent):
    def __init__(self, view: View, net: Network | None, equal: bool = False):
        super().__init__("A6" if net is None else "A5", view, net)
        self.equal = equal

    def plan(self, node: Node, q: Values, raw: int | None) -> Decision:
        grid = self.grid
        n = len(node.body)
        stage = phase(n, grid.capacity)
        cap = budget(n, grid.capacity, self.equal)
        if not node.since:
            self.seen.clear()
            self.visits.clear()
        key = (node.body, node.direction, node.target)
        repeat = self.seen[key] > 0
        self.seen[key] += 1
        self.visits[node.body[0]] += 1
        safe: dict[int, Node] = {}
        for turn in range(3):
            moved = grid.project(node, turn)
            if isinstance(moved, Node):
                safe[turn] = moved
        if not safe:
            return Decision(
                raw if raw is not None else 0,
                raw,
                "forced",
                3,
                repeat=repeat,
                late=stage == 4,
            )
        best_q = max(q[a] for a in safe)
        spaces = {a: grid.flood(s, collected=s.target is None) for a, s in safe.items()}
        deep = (
            stage >= 2
            or repeat
            or any(
                sp.exits <= 1
                or not sp.tail
                or sp.area < 0.8 * (safe[a].free.bit_count() + 2)
                for a, sp in spaces.items()
            )
        )
        near = any(
            sp.distance is not None and 0 <= sp.distance <= 2 for sp in spaces.values()
        )
        depth = (8, 9, 14, 22, 36)[stage] if deep else (4 if near else 0)
        quota = (cap - 3) // len(safe)
        priorities: dict[int, tuple[int, float]] = {}
        options: list[Option] = []
        expanded = 3
        limited = False
        for a, s in safe.items():
            sp = spaces[a]
            dist = sp.distance
            distance = (
                float(dist)
                if dist is not None and dist >= 0
                else 26 + 0.1 * grid.manhattan(s)
            )
            area = sp.area / (s.free.bit_count() + 2)
            # A disconnected tail can become reachable as the body advances.
            score = (9, 18, 22, 30, 32)[stage] * area + (13, 17, 23, 24, 25)[
                stage
            ] * sp.tail
            score += (0.25, 0.6, 0.85, 1.0, 1.0)[stage] * sp.exits - distance
            score += 0.65 * max(-4.0, q[a] - best_q)
            if s.target is None:
                score += (0, 1.6, 2.0, 2.0, 2.0)[stage] * sp.exits
            else:
                score -= 24 * self.seen[s.body, s.direction, s.target]
                if repeat:
                    score -= 3 * self.visits[s.body[0]]
            if stage >= 3:
                score += 20 * release(grid, s, 8 if stage == 3 else 16)
            search = explore(grid, s, sp, depth, quota, stage >= 2) if depth else None
            rank = 3
            if search is not None:
                expanded += search.expanded
                limited |= search.limited
                if search.status == "trapped":
                    rank = 1
                    score += search.depth
                elif search.status == "budget":
                    rank = 2
                elif search.status == "win":
                    rank = 5
                else:
                    score += (3, 5, 8, 10, 12)[stage] * search.tail
                    if search.status == "collection":
                        score += 3
                        if stage >= 2 and search.tail:
                            rank = 4
            if not s.free:
                rank = 6
            elif s.since == 150:
                rank = 0
            priorities[a] = (rank, score)
            options.append(Option(a, sp, score, search))
        turn = max(priorities, key=lambda i: priorities[i])
        cause = (
            "no_network"
            if raw is None
            else "raw"
            if turn == raw
            else "collision"
            if raw not in safe
            else "win"
            if not safe[turn].free
            else "inactivity"
            if safe[raw].since == 150
            else "repeat"
            if repeat
            else "lookahead"
            if priorities[turn][0] > priorities[raw][0]
            else "space"
        )
        return Decision(
            turn,
            raw,
            cause,
            expanded,
            depth,
            limited,
            stage == 4,
            repeat,
            tuple(options),
        )
