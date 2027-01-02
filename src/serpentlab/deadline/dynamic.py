"""Deadline-aware route commitment. The recurrent state belongs to one game."""

from collections import deque
from dataclasses import dataclass, replace

from serpentlab.evaluation.files import Record, check
from serpentlab.evaluation.planning.geometry import Node, View
from serpentlab.evaluation.planning.policy import Decision, Network, Values
from serpentlab.finish.progressive import Progressive

from .search import Route, search


@dataclass(frozen=True)
class Settings:
    method: str
    cap: int = 512
    dense: int = 60
    guard: int = 45
    trigger: int = 55
    margin: int = 18
    interval: int = 12


class Dynamic(Progressive):
    def __init__(
        self, view: View, net: Network | None, cfg: Settings, timed: bool = True
    ):
        super().__init__(view, net)
        self.cfg = cfg
        self.timed = timed
        self.committed: deque[tuple[Node, int]] = deque()
        self.event: Record = {}
        self.proposed: tuple[Route, ...] = ()

    def plan(self, node: Node, q: Values, raw: int | None) -> Decision:
        base = super().plan(node, q, raw)
        cfg = self.cfg
        self.event = {}
        self.proposed = ()
        if self.committed and (node.since == 0 or self.committed[0][0] != node):
            self.committed.clear()
            self.event["invalidated"] = True
        for option in base.options:
            if option.space.distance == 0 and node.free.bit_count() == 1:
                self.committed.clear()
                self.event.update(reason="win", base=base.turn)
                return replace(base, turn=option.turn, cause="win")
        remaining = 150 - node.since
        capacity = self.grid.capacity
        size = len(node.body) * 100
        if not self.committed:
            risk = any(
                o.turn == base.turn
                and (not o.space.tail or o.space.exits <= 1 or o.space.distance == -1)
                for o in base.options
            )
            sparse = size < cfg.guard * capacity
            dense = size >= cfg.dense * capacity
            urgent = self.timed and remaining <= cfg.trigger
            # Do not change easy openings unless cycling or running out of time.
            if not (base.repeat or urgent or dense or (risk and not sparse)):
                return base
            if (
                node.since % cfg.interval
                and not (self.timed and remaining in (1, 8, 20, 35, 50))
                and not (base.repeat and node.since % 4 == 0)
            ):
                return base
            found = search(self.grid, node, cfg.method, cfg.cap)
            self.proposed = found.paths
            route = found.best
            self.event.update(
                status=found.status,
                base=base.turn,
                expanded=found.expanded,
                limited=found.limited,
                pruned=found.pruned,
                remaining=remaining,
                lower=found.lower,
                trigger="time"
                if urgent
                else "repeat"
                if base.repeat
                else "density"
                if dense
                else "risk",
            )
            if not route:
                self.event["reason"] = "fallback"
                return base
            margin = remaining - len(route.turns)
            self.event.update(
                margin=margin,
                tail=route.tail,
                exits=route.exits,
                route="".join(map(str, route.turns)),
            )
            critical = self.timed and margin <= cfg.margin
            if route.win or (route.exits and route.tail):
                reason = "protected"
            elif critical or (urgent and route.exits):
                reason = "deadline"
            else:
                self.event["reason"] = "defer"
                return base
            self.event["reason"] = reason
            current = node
            for turn in route.turns:
                self.committed.append((current, turn))
                projected = self.grid.project(current, turn)
                if not isinstance(projected, Node):
                    raise AssertionError("Illegal route")
                current = projected
            check(current.target is None, "Unfinished route")
        else:
            self.event.update(
                reason="follow",
                base=base.turn,
                remaining=remaining,
                margin=remaining - len(self.committed),
            )
        expected, turn = self.committed.popleft()
        check(
            expected == node and any(o.turn == turn for o in base.options),
            "Stale route",
        )
        self.event.update(changed=turn != base.turn, turn=turn)
        return replace(
            base, turn=turn, cause="route" if turn != base.turn else base.cause
        )
