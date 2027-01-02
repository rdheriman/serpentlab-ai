"""Post-growth geometry. No game object, RNG or hypothetical fruit is used."""

from dataclasses import dataclass

from serpentlab.evaluation.planning.geometry import Grid, Node


@dataclass
class Budget:
    limit: int = 512
    used: int = 0
    path: int = 0
    future: int = 0
    cover: int = 0

    def spend(self, kind: str) -> bool:
        if self.used >= self.limit:
            return False
        self.used += 1
        if kind == "future":
            self.future += 1
        elif kind == "cover":
            self.cover += 1
        elif kind == "path":
            self.path += 1
        else:
            raise ValueError("Unknown charge")
        return True


@dataclass(frozen=True, slots=True)
class Mobility:
    exits: int
    depth: int
    branches: int
    tail_steps: int
    status: str
    witness: str


@dataclass(frozen=True, slots=True)
class Access:
    free: int
    static: int
    components: int
    narrow: int
    late: int
    timed: int

    @property
    def risk(self) -> float:
        return self.late / max(1, self.free)


def drift(grid: Grid, node: Node, turn: int) -> Node | None:
    """Move with the tail vacating and no further growth."""
    d = (node.direction + (0, -1, 1)[turn]) % 4
    head = node.body[0] + grid.deltas[d]
    bit = 1 << head
    available = node.free | (1 << node.body[-1])
    if not bit & available:
        return None
    return Node((head, *node.body[:-1]), available ^ bit, d, None, node.since + 1)


def mobility(
    grid: Grid, root: Node, horizon: int, budget: Budget, limit: int = 28
) -> Mobility:
    if horizon < 1:
        raise ValueError("Invalid horizon")
    start = budget.used
    exits = grid.exits(root)
    stack = [(root, "", 0, 0)]
    best = Mobility(exits, 0, 0, 0, "unknown", "")
    while stack:
        n, path, forks, tails = stack.pop()
        if len(path) > best.depth:
            best = Mobility(exits, len(path), forks, tails, "unknown", path)
        if len(path) == horizon:
            return Mobility(exits, horizon, forks, tails, "survived", path)
        if budget.used - start >= limit or not budget.spend("future"):
            return best
        children = [(a, k) for a in range(3) if (k := drift(grid, n, a)) is not None]
        for a, k in sorted(children, key=lambda t: grid.exits(t[1])):
            stack.append(
                (
                    k,
                    path + str(a),
                    forks + int(len(children) > 1),
                    tails + int(k.body[0] == n.body[-1]),
                )
            )
    return Mobility(
        exits, best.depth, best.branches, best.tail_steps, "trapped", best.witness
    )


def component(grid: Grid, mask: int, start: int) -> int:
    old = 0
    while start != old:
        old = start
        start |= grid.neighbors(start) & mask
    return start


def release(
    grid: Grid, n: Node, steps: int = 150, target: int = 0
) -> tuple[int, int | None]:
    """Relax motion and discard new segments. Missing cells are provably late."""
    head = 1 << n.body[0]
    available = n.free | head
    reach = head
    for t in range(1, steps + 1):
        if t <= len(n.body):
            available |= 1 << n.body[-t]
        reach |= grid.neighbors(reach) & available
        if target and reach & target:
            return reach, t
        if not target and not n.free & ~reach:
            break
    return reach, None


def access(grid: Grid, n: Node) -> Access:
    free = n.free
    size = free.bit_count()
    static = (component(grid, free, 1 << n.body[0]) & free).bit_count()
    rest = free
    count = 0
    while rest:
        count += 1
        rest ^= component(grid, rest, rest & -rest)
    adjacent = twice = 0
    for shift in grid.deltas:
        mask = free << shift if shift > 0 else free >> -shift
        twice |= adjacent & mask
        adjacent |= mask
    narrow = (free & ~twice).bit_count()
    timed = (release(grid, n)[0] & free).bit_count()
    return Access(size, static, count, narrow, size - timed, timed)
