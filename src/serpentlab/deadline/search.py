"""Bounded searches over the same visible ordered-body model."""

from collections import deque
from dataclasses import dataclass
from heapq import heappop, heappush, nsmallest
from typing import NamedTuple

from serpentlab.evaluation.files import check
from serpentlab.evaluation.planning.geometry import Grid, Node, View
from serpentlab.game import GameState, step

METHODS = ("bfs", "astar", "beam")
WIDTH = 12


class Route(NamedTuple):
    turns: bytes
    exits: int
    tail: bool
    area: int
    win: bool

    def rank(self) -> tuple[bool, bool, bool, int, int, int]:
        return (
            self.win,
            self.exits > 0,
            self.tail,
            self.exits,
            self.area,
            -len(self.turns),
        )


@dataclass(frozen=True)
class Result:
    status: str
    paths: tuple[Route, ...]
    expanded: int
    pruned: bool
    limited: bool
    lower: int

    @property
    def best(self) -> Route | None:
        return max(self.paths, key=Route.rank, default=None)


def distances(grid: Grid, target: int) -> dict[int, int]:
    """Reverse BFS ignores the moving snake. Only fixed walls can block it."""
    ans = {target: 0}
    queue = deque([target])
    while queue:
        pos = queue.popleft()
        for shift in grid.deltas:
            x = pos + shift
            if x not in ans and grid.floor & (1 << x):
                ans[x] = ans[pos] + 1
                queue.append(x)
    return ans


def optimistic(grid: Grid, node: Node) -> int | None:
    """Allow arbitrary waits, reversal and no new body cells. A necessary condition."""
    available = node.free | (1 << node.body[0])
    reachable = 1 << node.body[0]
    assert node.target is not None
    for t in range(1, 151 - node.since):
        if t <= len(node.body):
            available |= 1 << node.body[-t]
        reachable |= grid.neighbors(reachable) & available
        if reachable & (1 << node.target):
            return t
    return None


def verify_path(state: GameState, path: Route, grid: Grid) -> None:
    """Independent replay outside search. Never pass the new fruit to a policy."""
    original = state.score
    for turn in path.turns:
        check(not state.done and state.score == original, "Path went past collection")
        state = step(state, turn)
    check(
        state.score == original + 1 and state.since == 0 and state.done == path.win,
        "Bad witness",
    )
    if not path.win:
        node = grid.node(View.visible(state))
        s = grid.flood(node)
        check(
            (s.tail, s.exits, s.area) == (path.tail, path.exits, path.area),
            "Exit mismatch",
        )


def search(grid: Grid, root: Node, method: str, cap: int, width: int = WIDTH) -> Result:
    """Count popped live states. A goal is recognized while expanding its parent."""
    if (
        method not in METHODS
        or cap < 1
        or width < 1
        or root.target is None
        or root.since >= 150
    ):
        raise ValueError("Invalid search")
    dist = distances(grid, root.target)
    lower = dist.get(root.body[0], 151)
    if lower > 150 - root.since or optimistic(grid, root) is None:
        return Result("deadline", (), 0, False, False, lower)
    queue = deque([(root, b"")])
    heap = [(lower, 0, 0, root, b"")]
    beam: list[tuple[int, int, int, Node, bytes]] = []
    # Within one call the layout and target are invariant. Time matters.
    seen = {root}
    goals: list[Route] = []
    expanded = serial = 0
    pruned = False
    limited = False
    while True:
        if method == "astar":
            if not heap:
                break
            _, _, _, current, turns = heappop(heap)
        else:
            if not queue and beam:
                pruned |= len(beam) > width
                queue.extend((n, p) for _, _, _, n, p in nsmallest(width, beam))
                beam.clear()
            if not queue:
                break
            current, turns = queue.popleft()
        if expanded >= cap:
            limited = True
            break
        expanded += 1
        for turn in range(3):
            nxt = grid.project(current, turn)
            if not isinstance(nxt, Node):
                continue
            path = turns + bytes([turn])
            if nxt.target is None:
                space = grid.flood(nxt, collected=True)
                route = Route(path, space.exits, space.tail, space.area, not nxt.free)
                goals.append(route)
                if route.win or (route.tail and route.exits) or len(goals) >= 8:
                    return Result("path", tuple(goals), expanded, pruned, False, lower)
                continue
            h = dist[nxt.body[0]]
            if h + nxt.since > 150 or nxt in seen:
                continue
            seen.add(nxt)
            serial += 1
            if method == "astar":
                heappush(heap, (h + len(path), -len(path), serial, nxt, path))
            elif method == "bfs":
                queue.append((nxt, path))
            else:
                beam.append((h, -grid.exits(nxt), serial, nxt, path))
    status = "path" if goals else "unknown" if limited or pruned else "exhausted"
    return Result(status, tuple(goals), expanded, pruned, limited, lower)
