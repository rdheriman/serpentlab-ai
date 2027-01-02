"""Sparse intervention with constant public settings and per-game state."""

from collections import deque
from dataclasses import dataclass
from time import perf_counter_ns

from serpentlab.evaluation.files import Record, check
from serpentlab.evaluation.planning.geometry import Grid, Node, View
from serpentlab.evaluation.planning.policy import Agent, Decision, Network, Values

from .cover import cover, project
from .geometry import Budget
from .routes import Choice, beam, estimate

MODES = ("systematic", "Q07", "Q08", "delay", "geometry")


@dataclass(frozen=True)
class Config:
    budget: int = 512
    width: int = 12
    horizon: int = 8
    stalled: int = 68
    dense_stalled: int = 48
    margin: int = 22
    dense: int = 50
    cover_at: int = 70
    retry: int = 8
    cover_limit: int = 128


def viable(grid: Grid, node: Node) -> bool:
    return node.since < 150 and (not node.free or grid.exits(node) > 0)


def grow_path(grid: Grid, root: Node, path: bytes) -> list[tuple[Node, int]]:
    plan: list[tuple[Node, int]] = []
    for a in path:
        if a > 2 or root.target is None or root.since >= 150:
            raise ValueError("Invalid prefix")
        plan.append((root, a))
        nxt = grid.project(root, a)
        if not isinstance(nxt, Node):
            raise ValueError("Illegal prefix")
        root = nxt
    if root.target is not None:
        raise ValueError("Unfinished prefix")
    return plan


class Hybrid(Agent):
    def __init__(
        self,
        view: View,
        network: Network | None,
        mode: str,
        config: Config = Config(),
        stage: int = 2,
    ):
        super().__init__("A6" if network is None else "A1", view, network)
        if mode not in MODES or (mode == "geometry") != (network is None):
            raise ValueError("Unknown intervention")
        self.name = mode
        self.cfg = config
        self.stage = stage
        self.plan_steps: deque[tuple[Node, int]] = deque()
        self.event: Record = {}
        self.proposals: list[Choice] = []
        self.retry_at = 0

    def plan(self, node: Node, q: Values, raw: int | None) -> Decision:
        self.event = {}
        self.proposals = []
        grid = self.grid
        cfg = self.cfg
        if not node.since:
            self.seen.clear()
            self.retry_at = 0
        key = node.body, node.direction, node.target
        repeat = key in self.seen
        self.seen[key] += 1
        event = self.event
        if self.plan_steps:
            if node.since and self.plan_steps[0][0] == node:
                _, a = self.plan_steps.popleft()
                event.update(reason="follow", turn=a, raw=raw)
                return Decision(a, raw, "follow", repeat=repeat)
            self.plan_steps.clear()
            event["invalidated"] = True
        budget = Budget(cfg.budget)
        budget.spend("path")
        legal = {
            a: n for a in range(3) if isinstance((n := grid.project(node, a)), Node)
        }
        if not legal:
            event.update(reason="forced", raw=raw, turn=raw or 0, expanded=1)
            return Decision(raw or 0, raw, "forced", 1, repeat=repeat)
        fruit = next((a for a, n in legal.items() if n.target is None), None)
        if fruit is not None and not legal[fruit].free:
            event.update(reason="win", turn=fruit, raw=raw, expanded=1)
            return Decision(fruit, raw, "win", 1, repeat=repeat)
        remaining = 150 - node.since
        dense = len(node.body) * 100 >= cfg.dense * grid.capacity
        high = len(node.body) * 100 >= cfg.cover_at * grid.capacity
        danger = raw is not None and raw not in legal
        default = (
            raw if raw is not None and raw in legal else max(legal, key=lambda a: q[a])
        )
        low = grid.exits(legal[default]) <= 1
        delay = node.since >= (cfg.dense_stalled if dense else cfg.stalled) or (
            remaining <= grid.manhattan(node) + cfg.margin
        )
        time_only = self.name == "delay"
        systematic = self.name in ("systematic", "geometry")
        trigger = (
            "repeat"
            if repeat
            else "collision"
            if danger and not time_only
            else "deadline"
            if delay and (node.since >= self.retry_at or remaining <= 2)
            else "growth"
            if fruit == default and not time_only
            else "partition"
            if not time_only and dense and low and node.since >= self.retry_at
            else "cover"
            if self.name == "Q08" and high and node.since >= self.retry_at
            else "systematic"
            if systematic
            else ""
        )
        if not trigger:
            if time_only and raw is not None:
                default = raw
            if event:
                event.update(reason="invalidated", raw=raw, turn=default)
            return Decision(default, raw, "raw", 1, repeat=repeat)
        stage = 0 if time_only else self.stage
        event.update(
            trigger=trigger,
            raw=raw,
            remaining=remaining,
            repeat=repeat,
            cover_ns=0,
            geometry_ns=0,
            search_ns=0,
        )
        options: list[tuple[bytes, Node, str]] = []
        if self.name == "Q08" and high:
            start = perf_counter_ns()
            result = cover(grid, node, budget, cfg.cover_limit)
            event.update(
                cover_ns=perf_counter_ns() - start,
                cover=result.status,
                constraint=result.obstruction,
                covered=len(result.trail),
            )
            if result.route:
                checked = project(grid, node, result.trail)
                assert checked is not None and checked[0] == result.route
                options.append((*checked, "cover"))
        # A safe immediate bite with no evidence of isolation needs no detour.
        immediate: Choice | None = None
        if fruit is not None and stage:
            immediate, cost = estimate(
                grid, legal[fruit], bytes([fruit]), stage, budget, "direct", cfg.horizon
            )
            event["geometry_ns"] += cost
            self.proposals.append(immediate)
        uncertain = (
            immediate is None
            or immediate.future.status != "survived"
            or (immediate.space is not None and immediate.space.late > 0)
        )
        if uncertain:
            tick = perf_counter_ns()
            found, limited = beam(grid, node, budget, q, width=cfg.width, reserve=116)
            event.update(search_ns=perf_counter_ns() - tick, limited=limited)
            options.extend((p, n, "beam") for p, n in found)
        for path, grown, origin in options:
            if any(c.path == path for c in self.proposals):
                continue
            proposal, cost = estimate(
                grid, grown, path, stage, budget, origin, cfg.horizon
            )
            event["geometry_ns"] += cost
            self.proposals.append(proposal)
        best = max(self.proposals, key=lambda x: x.rank(stage, q), default=None)
        viable_turns = [a for a, n in legal.items() if viable(grid, n) and a != fruit]
        avoid = (
            best is not None
            and stage > 0
            and best.future.status == "trapped"
            and bool(viable_turns)
        )
        if best and not avoid:
            future = best.future
            self.plan_steps.extend(grow_path(grid, node, best.path))
            _, turn = self.plan_steps.popleft()
            reason = "route"
            event.update(
                source=best.source,
                route="".join(map(str, best.path)),
                margin=remaining - len(best.path),
                future=future.status,
                depth=future.depth,
                exits=future.exits,
                late=best.space.late if best.space else None,
            )
        else:
            self.retry_at = node.since + cfg.retry
            if avoid:
                reason = "avoid_trap"
            elif not viable_turns:
                reason = "no_better_option"
            else:
                reason = "fallback"
            if default in viable_turns and not repeat and raw is not None:
                turn = default
            elif time_only and raw is not None and not best:
                turn = raw
            elif viable_turns:

                def merit(a: int) -> tuple[float, ...]:
                    n = legal[a]
                    area = grid.flood(n)
                    return (
                        float((n.body, n.direction, n.target) not in self.seen),
                        float(area.tail),
                        area.area,
                        area.exits,
                        q[a],
                        -grid.manhattan(n),
                    )

                tick = perf_counter_ns()
                turn = max(viable_turns, key=merit)
                event["geometry_ns"] += perf_counter_ns() - tick
            else:
                turn = fruit if fruit is not None else default
        if fruit is not None and turn != fruit:
            event.update(
                deferred=True,
                refused=fruit == raw,
                zero=grid.exits(legal[fruit]) == 0,
                trap=bool(immediate and immediate.future.status == "trapped"),
            )
        event.update(
            reason=reason,
            turn=turn,
            expanded=budget.used,
            after=budget.future,
            construction=budget.cover,
            candidates=len(self.proposals),
        )
        check(budget.used <= cfg.budget, "Exceeded decision budget")
        return Decision(
            turn,
            raw,
            reason,
            budget.used,
            limited=event.get("limited", False),
            repeat=repeat,
        )
