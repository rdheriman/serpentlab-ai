"""One shared expansion account for visible routes, escape and optional cover."""

from dataclasses import dataclass
from heapq import nsmallest
from time import perf_counter_ns

from serpentlab.deadline.search import distances
from serpentlab.evaluation.planning.geometry import Grid, Node
from serpentlab.evaluation.planning.policy import Values

from .geometry import Access, Budget, Mobility, access, mobility


@dataclass(frozen=True, slots=True)
class Choice:
    path: bytes
    grown: Node
    future: Mobility
    space: Access | None
    tail: bool
    source: str

    def rank(self, stage: int, values: Values) -> tuple[float, ...]:
        if stage == 0:
            return (-len(self.path), values[self.path[0]])
        safe = self.future
        coverage = self.space
        return (
            float(not self.grown.free),
            float(safe.status == "survived"),
            float(safe.status != "trapped"),
            safe.depth,
            -coverage.risk if coverage else 0,
            float(self.tail),
            float(self.source == "cover"),
            min(safe.exits, 2),
            -len(self.path),
            safe.branches,
            values[self.path[0]],
        )


def beam(
    grid: Grid,
    root: Node,
    budget: Budget,
    values: Values,
    limit: int = 4,
    width: int = 12,
    reserve: int = 100,
) -> tuple[list[tuple[bytes, Node]], bool]:
    assert root.target is not None
    lower = distances(grid, root.target)
    if lower.get(root.body[0], 151) > 150 - root.since:
        return [], False
    layer = [(root, b"")]
    goals: list[tuple[bytes, Node]] = []
    seen = {root}
    dropped = False
    order = sorted(range(3), key=lambda a: -values[a])
    while layer:
        candidates: list[tuple[int, int, int, Node, bytes]] = []
        for node, path in layer:
            if budget.used >= budget.limit - reserve or not budget.spend("path"):
                return goals, True
            for a in order:
                child = grid.project(node, a)
                if not isinstance(child, Node):
                    continue
                seq = path + bytes([a])
                if child.target is None:
                    goals.append((seq, child))
                    if not child.free or len(goals) >= limit:
                        return goals, dropped
                    continue
                h = lower[child.body[0]]
                if h + child.since > 150 or child in seen:
                    continue
                seen.add(child)
                candidates.append((h, -grid.exits(child), len(candidates), child, seq))
        if goals and len(layer[0][1]) + 1 >= len(goals[0][0]) + 2:
            return goals, True
        dropped |= len(candidates) > width
        layer = [(n, p) for _, _, _, n, p in nsmallest(width, candidates)]
    return goals, dropped


def estimate(
    grid: Grid,
    grown: Node,
    path: bytes,
    stage: int,
    budget: Budget,
    source: str,
    horizon: int = 8,
) -> tuple[Choice, int]:
    tick = perf_counter_ns()
    area = grid.flood(grown, collected=True)
    info = access(grid, grown) if stage >= 2 else None
    elapsed = perf_counter_ns() - tick
    future = mobility(grid, grown, horizon if stage else 1, budget, limit=20)
    return Choice(path, grown, future, info, area.tail, source), elapsed
