"""Public 15 × 15 contract. All coordinates are zero-based, x before y."""

from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from serpentlab.deadline.dynamic import Dynamic
from serpentlab.evaluation.planning.geometry import Grid, Node, View, ending
from serpentlab.evaluation.planning.policy import Agent, Values
from serpentlab.game import Board, Cell, Difficulty, Direction, validate_terrain
from serpentlab.survival.policy import Hybrid, grow_path

from .decisions import RULES, SIGNATURE, Outcome, Profile

type Axis = Annotated[int, Field(ge=0, le=14)]
type Point = Annotated[list[Axis], Field(min_length=2, max_length=2)]
type Index = Annotated[int, Field(ge=0, le=270)]
type Visit = Annotated[list[Index], Field(min_length=6, max_length=227)]
type Count = Annotated[int, Field(ge=0, le=33300)]
type Digest = Annotated[str, Field(pattern="^[a-f0-9]{64}$", max_length=64)]
type Level = Literal["0x1", "8x1", "4x3"]


class Strict(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)


class Identity(Strict):
    contract: Literal["2.0"]
    version: Digest = Field(description="SHA-256 du catalogue de développement")
    rules: Literal["serpentlab-m01-m02a-v1"]
    weights: Digest | None
    agent: Profile
    level: Level
    session: str = Field(
        pattern="^[a-zA-Z0-9_-]{1,64}$",
        max_length=64,
        description="Identifiant opaque de corrélation, non conservé",
    )
    step: int = Field(ge=1, le=33300, description="Prochain pas, départ à 1")


class Position(Strict):
    width: int = Field(ge=15, le=15)
    height: int = Field(ge=15, le=15)
    body: list[Point] = Field(
        min_length=3,
        max_length=224,
        description="Tête puis queue, [x,y] depuis le coin haut gauche",
    )
    obstacles: list[Point] = Field(max_length=12)
    target: Point
    direction: int = Field(ge=0, le=3, description="0 est, 1 sud, 2 ouest, 3 nord")
    score: int = Field(ge=0, le=221)
    since: int = Field(ge=0, lt=150, description="Pas depuis la dernière collecte")
    moves: Count
    steps: Count
    end_reason: None

    def view(self, level: Level) -> View:
        board = Board()
        body = tuple((x, y) for x, y in self.body)
        walls = tuple((x, y) for x, y in self.obstacles)
        validate_terrain(board, Difficulty(level), walls)
        if (
            len(body) != self.score + 3
            or self.steps != self.moves
            or not self.score <= self.steps - self.since <= self.score * 150
            or (not self.steps and body != board.initial_body)
        ):
            raise ValueError("Invalid counters")
        target: Cell = (self.target[0], self.target[1])
        return View(
            board, frozenset(walls), body, Direction(self.direction), target, self.since
        )


class Memory(Strict):
    seen: list[Visit] = Field(
        max_length=149,
        description="Par visite [effectif, corps…, cap, pomme]. Case = 17(y+1)+x+1",
    )
    plan: str = Field(
        pattern="^[012]*$",
        max_length=150,
        description="Actions restantes jusqu’à la collecte",
    )
    expected: list[Index] = Field(
        max_length=227,
        description="Si plan engagé [corps…, cap, pomme, inactivité] à retrouver",
    )
    retry: int = Field(ge=0, le=157, description="Seuil de nouvelle tentative Q07")

    @classmethod
    def empty(cls) -> Self:
        return cls(seen=[], plan="", expected=[], retry=0)


def check_body(grid: Grid, body: tuple[int, ...], direction: int, target: int) -> None:
    if (
        not 0 <= direction <= 3
        or body[0] - body[1] != grid.deltas[direction]
        or len(set(body)) != len(body)
        or target in body
        or any(not grid.floor & (1 << p) for p in (*body, target))
        or any(x - y not in grid.deltas for x, y in zip(body, body[1:], strict=False))
    ):
        raise ValueError("Invalid body")


class Query(Identity):
    state: Position
    memory: Memory

    @model_validator(mode="after")
    def consistent(self) -> Self:
        view = self.state.view(self.level)
        grid = Grid(view)
        root = grid.node(view)
        target = grid.index(view.target)
        check_body(grid, root.body, root.direction, target)
        if (
            self.step != self.state.steps + 1
            or self.version != SIGNATURE
            or self.rules != RULES
            or (self.weights is None) != (self.agent == "A6")
        ):
            raise ValueError("Incompatible identity")
        m = self.memory
        if not root.since or self.agent == "G11000" or self.agent.endswith("-A0"):
            if m != Memory.empty():
                raise ValueError("Unexpected memory")
            return self
        if sum(row[0] for row in m.seen) != root.since:
            raise ValueError("Incomplete history")
        keys: set[tuple[int, ...]] = set()
        previous: tuple[int, ...] = ()
        for count, *cells, d, t in m.seen:
            body = tuple(cells)
            if not count or t != target or len(body) != len(root.body) or body in keys:
                raise ValueError("Invalid visit")
            check_body(grid, body, d, t)
            if (
                not previous
                and not self.state.score
                and body != tuple(map(grid.index, view.board.initial_body))
            ):
                raise ValueError("Wrong start")
            if previous and len(m.seen) == root.since and previous[:-1] != body[1:]:
                raise ValueError("Discontinuous history")
            keys.add(body)
            previous = body
        if len(m.seen) == root.since and previous[:-1] != root.body[1:]:
            raise ValueError("Wrong last visit")
        if m.retry and (
            not self.agent.endswith("-Q07") or not 8 <= m.retry <= root.since + 7
        ):
            raise ValueError("Invalid retry")
        if m.plan:
            if (
                self.agent == "A6"
                or len(m.plan) > 150 - root.since
                or m.expected != [*root.body, root.direction, target, root.since]
            ):
                raise ValueError("Stale plan")
            grow_path(grid, root, bytes(map(int, m.plan)))
        elif m.expected:
            raise ValueError("Unexpected plan origin")
        return self

    def restore(self, actor: Agent, view: View) -> None:
        for count, *cells, d, t in self.memory.seen:
            actor.seen[tuple(cells), d, t] = count
            if not isinstance(actor, Hybrid):
                actor.visits[cells[0]] += count
        if isinstance(actor, Hybrid):
            actor.retry_at = self.memory.retry
        if self.memory.plan and isinstance(actor, (Hybrid, Dynamic)):
            path = grow_path(
                actor.grid, actor.grid.node(view), bytes(map(int, self.memory.plan))
            )
            (actor.plan_steps if isinstance(actor, Hybrid) else actor.committed).extend(
                path
            )


def resulting(actor: Agent, view: View, out: Outcome) -> Memory:
    grid = actor.grid
    child = grid.project(grid.node(view), out.choice.turn)
    if (
        not actor.seen
        or not isinstance(child, Node)
        or child.target is None
        or ending(child) is not None
    ):
        return Memory.empty()
    plan = out.plan[1:]
    return Memory(
        seen=[
            [n, *body, d, t] for (body, d, t), n in actor.seen.items() if t is not None
        ],
        plan=plan,
        expected=[*child.body, child.direction, child.target, child.since]
        if plan
        else [],
        retry=out.retry,
    )


class Search(Strict):
    states: int
    depth: int
    limited: bool
    repeat: bool
    extra: int


class Answer(Identity):
    raw: int | None
    action: int = Field(description="0 droit, 1 gauche, 2 droite relativement au cap")
    q_values: Values | None
    q_order: tuple[str, str, str] | None
    cause: str
    reason: str
    trigger: str
    invalid: bool
    plan: str = Field(description="Plan proposé, action actuelle incluse")
    search: Search
    memory: Memory = Field(description="Après cette action, vide si collecte ou fin")
