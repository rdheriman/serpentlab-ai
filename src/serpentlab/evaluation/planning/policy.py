"""Seven deterministic policies. The two adaptive policies share all planning code."""

from collections import Counter
from dataclasses import dataclass
from typing import Protocol

from serpentlab.inference.runtime import action
from serpentlab.training.observation import Observation, encode

from .geometry import INACTIVITY, Grid, Node, Space, View
from .search import Search, explore

AGENTS = ("A0", "A1", "A2", "A3", "A4", "A5", "A6")
type Values = tuple[float, float, float]


class Network(Protocol):
    def predict(self, observation: Observation) -> list[Observation]: ...


@dataclass(frozen=True, slots=True)
class Settings:
    shallow: int = 4
    deep: int = 8
    budget: int = 96
    late_budget: int = 384
    late_fill: float = 0.75
    restricted: float = 0.75
    near: int = 2
    q_weight: float = 0.65
    q_clip: float = 4.0
    tail_bonus: float = 16.0
    space_weight: float = 10.0
    exit_weight: float = 0.35
    blocked_cost: float = 26.0
    manhattan_weight: float = 0.1
    future_tail: float = 4.0
    path_bonus: float = 3.0
    repeat_cost: float = 22.0
    visit_cost: float = 2.5

    def __post_init__(self) -> None:
        if not (3 <= self.budget <= 256 and self.budget < self.late_budget <= 1024):
            raise ValueError("Invalid state budgets")


@dataclass(frozen=True, slots=True)
class Option:
    turn: int
    space: Space
    score: float
    search: Search | None


@dataclass(frozen=True, slots=True)
class Decision:
    turn: int
    raw: int | None
    cause: str
    states: int = 0
    depth: int = 0
    limited: bool = False
    late: bool = False
    repeat: bool = False
    options: tuple[Option, ...] = ()


class Agent:
    """Construct once per game. No access to any game object or validation trace."""

    def __init__(
        self,
        name: str,
        view: View,
        net: Network | None = None,
        settings: Settings = Settings(),
    ):
        if name not in AGENTS or (name == "A6") != (net is None):
            raise ValueError("Wrong network for agent")
        self.name = name
        self.net = net
        self.grid = Grid(view)
        self.settings = settings
        self.seen: Counter[tuple[tuple[int, ...], int, int | None]] = Counter()
        self.visits: Counter[int] = Counter()

    def decide(self, view: View) -> Decision:
        raw = None
        q: Values = (0.0, 0.0, 0.0)
        if self.net is not None:
            out = self.net.predict(encode(view.observation_state()))[0]
            raw = action(out)
            if self.name == "A0":
                return Decision(raw, raw, "raw")
            q = (float(out[0]), float(out[1]), float(out[2]))
        return self.plan(self.grid.node(view), q, raw)

    def plan(self, node: Node, q: Values, raw: int | None) -> Decision:
        grid, cfg = self.grid, self.settings
        adaptive = self.name in ("A5", "A6")
        late = adaptive and len(node.body) >= cfg.late_fill * grid.capacity
        repeated = False
        if adaptive:
            if not node.since:
                self.seen.clear()
                self.visits.clear()
            key = (node.body, node.direction, node.target)
            repeated = self.seen[key] > 0
            self.seen[key] += 1
            self.visits[node.body[0]] += 1
        safe: dict[int, Node] = {}
        for a in range(3):
            result = grid.project(node, a)
            if isinstance(result, Node):
                safe[a] = result
        if not safe:
            return Decision(
                raw if raw is not None else 0,
                raw,
                "forced",
                3,
                late=late,
                repeat=repeated,
            )
        greedy = max(safe, key=lambda a: q[a])
        if self.name == "A1":
            return Decision(greedy, raw, "raw" if greedy == raw else "collision", 3)

        spaces = {a: grid.flood(s, collected=s.target is None) for a, s in safe.items()}
        base: dict[int, float] = {}
        risk = repeated or late
        serious = repeated or late
        for a, s in safe.items():
            info = spaces[a]
            fraction = info.area / (s.free.bit_count() + 2)
            dist = info.distance
            cost = (
                float(dist)
                if dist is not None and dist >= 0
                else cfg.blocked_cost + cfg.manhattan_weight * grid.manhattan(s)
            )
            score = (
                cfg.space_weight * fraction
                + cfg.tail_bonus * info.tail
                + cfg.exit_weight * info.exits
                - cost
                + cfg.q_weight * max(-cfg.q_clip, q[a] - q[greedy])
            )
            if adaptive and s.target is not None:
                score -= cfg.repeat_cost * self.seen[(s.body, s.direction, s.target)]
                if repeated:
                    score -= cfg.visit_cost * self.visits[s.body[0]]
            base[a] = score
            danger = info.exits <= 1 or not info.tail or fraction < cfg.restricted
            risk |= danger or cost <= cfg.near
            serious |= danger

        depth = 0
        if risk and self.name in ("A3", "A4", "A5", "A6"):
            deep = self.name == "A4" or (adaptive and serious)
            depth = cfg.deep if deep else cfg.shallow
        quota = ((cfg.late_budget if late else cfg.budget) - 3) // len(safe)
        states = 3
        limited = False
        options: list[Option] = []
        keys: dict[int, tuple[int, float]] = {}
        for a, s in safe.items():
            space = spaces[a]
            score = base[a]
            search = explore(grid, s, space, depth, quota, late) if depth else None
            priority = 3
            if search is not None:
                states += search.expanded
                limited |= search.limited
                if search.status == "trapped":
                    priority = 1
                    score += search.depth
                elif search.status == "budget":
                    priority = 2
                else:
                    score += cfg.future_tail * search.tail
                    if search.status == "win":
                        priority = 5
                    elif search.status == "collection":
                        score += cfg.path_bonus
                        if late:
                            priority = 4
            elif not space.exits:
                priority = 1
            if not s.free:
                priority = 6
            elif s.since == INACTIVITY:
                priority = 0
            keys[a] = (priority, score)
            options.append(Option(a, space, score, search))

        turn = max(keys, key=lambda a: keys[a])
        if raw is None:
            cause = "no_network"
        elif turn == raw:
            cause = "raw"
        elif raw not in safe:
            cause = "collision"
        elif not safe[turn].free:
            cause = "win"
        elif safe[raw].since == INACTIVITY:
            cause = "inactivity"
        elif late:
            cause = "endgame"
        elif repeated:
            cause = "repeat"
        elif depth and (keys[raw][0] < keys[turn][0] or base[turn] < base[raw]):
            cause = "lookahead"
        else:
            cause = "space"
        return Decision(
            turn, raw, cause, states, depth, limited, late, repeated, tuple(options)
        )
