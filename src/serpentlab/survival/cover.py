"""Bounded static open paths from the head. Only the first fruit is executable."""

from dataclasses import dataclass

from serpentlab.evaluation.planning.geometry import Grid, Node

from .geometry import Budget, component, drift


@dataclass(frozen=True)
class Cover:
    status: str
    obstruction: str
    trail: tuple[int, ...]
    route: bytes
    exit_path: bytes


def cells(bits: int):
    while bits:
        low = bits & -bits
        yield low.bit_length() - 1
        bits ^= low


def restriction(grid: Grid, head: int, free: int) -> str:
    """Necessary conditions for this suffix, never for the board as a whole."""
    if not free:
        return ""
    if component(grid, free, 1 << head) & free != free:
        return "disconnected"
    whole = free | (1 << head)
    x, y = grid.cell(head)
    same = 0
    leaves = 0
    for v in cells(free):
        a, b = grid.cell(v)
        same += int((x + y + a + b) % 2 == 0)
        leaves += int((grid.neighbors(1 << v) & whole).bit_count() == 1)
    if same != free.bit_count() // 2:
        return "parity"
    return "endpoints" if leaves > 1 else ""


def project(
    grid: Grid, root: Node, trail: tuple[int, ...]
) -> tuple[bytes, Node] | None:
    """Check the complete geometric certificate and the legal prefix separately."""
    pos = root.body[0]
    free = root.free
    current = root
    moves = bytearray()
    for v in trail:
        if v < 0 or v >= grid.stride * grid.stride or not (1 << v) & free:
            return None
        if not (1 << v) & grid.neighbors(1 << pos):
            return None
        free ^= 1 << v
        if current.target is not None:
            if current.since >= 150:
                return None
            delta = (grid.deltas.index(v - pos) - current.direction) % 4
            if delta == 2:
                return None
            a = (0, 2, -1, 1)[delta]
            nxt = grid.project(current, a)
            if not isinstance(nxt, Node) or nxt.body[0] != v:
                return None
            current = nxt
            moves.append(a)
        pos = v
    if current.target is not None:
        return None
    return bytes(moves), current


def tail_escape(grid: Grid, n: Node, budget: Budget) -> bytes:
    """Witness an actual entry into the moving tail without further growth."""
    stack = [(n, b"")]
    start = budget.used
    while stack and budget.used - start < 24 and budget.spend("cover"):
        node, seq = stack.pop()
        options: list[tuple[int, Node, bytes]] = []
        for a in range(3):
            nxt = drift(grid, node, a)
            if nxt is None:
                continue
            path = seq + bytes([a])
            if node.body[-1] == nxt.body[0]:
                return path
            if len(path) < 16:
                x, y = grid.cell(nxt.body[0])
                u, v = grid.cell(nxt.body[-1])
                options.append((abs(x - u) + abs(y - v), nxt, path))
        stack.extend((child, path) for _, child, path in sorted(options, reverse=True))
    return b""


def cover(grid: Grid, root: Node, budget: Budget, cap: int = 128) -> Cover:
    """Try least-degree first, tracking a partial prefix even on a failed suffix."""
    start = budget.used
    head = root.body[0]
    reason = restriction(grid, head, root.free)
    stack: list[tuple[int, int, tuple[int, ...]]] = [(head, root.free, ())]
    partial: tuple[int, ...] = ()
    full: tuple[int, ...] = ()
    while stack and budget.used - start < cap and budget.spend("cover"):
        at, free, trail = stack.pop()
        if not free:
            full = trail
            break
        if root.target in trail and len(trail) > len(partial):
            partial = trail
        if not reason and restriction(grid, at, free):
            continue
        for v in sorted(
            cells(grid.neighbors(1 << at) & free),
            key=lambda p, f=free: (grid.neighbors(1 << p) & f).bit_count(),
            reverse=True,
        ):
            stack.append((v, free ^ (1 << v), (*trail, v)))
    trail = full or partial
    route = project(grid, root, trail)
    if full and route is not None:
        return Cover("complete", reason, full, route[0], b"")
    if partial and route is not None and not full:
        path = tail_escape(grid, route[1], budget)
        if path:
            return Cover("partial", reason, trail, route[0], path)
    if full:
        return Cover("complete", "late_target", full, b"", b"")
    return Cover("unknown", reason, (), b"", b"")
