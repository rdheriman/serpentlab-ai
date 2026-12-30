from collections import Counter, deque
from dataclasses import dataclass
from statistics import mean, median
from typing import Any

import numpy as np
from pydantic import BaseModel, Field

from serpentlab.game import Cell, Difficulty, Direction, GameState

from ..environment import Info, SerpentEnv
from ..observation import Observation
from .config import Parameters, Profile

type Record = dict[str, Any]
type Position = tuple[tuple[Cell, ...], Direction, Cell | None]


def position(state: GameState) -> Position:
    return state.body, state.direction, state.target


def final_period(history: list[Position]) -> int | None:
    for period in range(1, min(50, len(history) // 3) + 1):
        if history[-3 * period :] == history[-period:] * 3:
            return period
    return None


class Scenario(BaseModel):
    number: int
    difficulty: Difficulty
    seed: int
    extra: bool


class Episode(Scenario):
    score: int
    transitions: int
    moves: int
    reward: float
    reason: str
    period: int | None


class Active(BaseModel):
    scenario: Scenario
    actions: list[int]


class Progress(BaseModel):
    assigned: int = 0
    moves: int = 0
    episodes: list[Episode] = Field(default_factory=list[Episode])
    history: list[Record] = Field(default_factory=list[Record])
    catalogue: list[Record] = Field(default_factory=list[Record])
    evaluations: list[Record] = Field(default_factory=list[Record])
    training_seconds: float = 0
    last_loss: float | None = None


@dataclass
class Scheduler:
    order: list[Difficulty]
    first_seed: int
    progress: Progress

    def assign(self) -> Scenario:
        index = self.progress.assigned
        self.progress.assigned += 1
        extra = index >= len(self.order)
        # Auto-reset still needs a new scenario on the final vector step.
        return Scenario(
            number=index + 1,
            difficulty=Difficulty.HARD if extra else self.order[index],
            seed=self.first_seed + index,
            extra=extra,
        )


class TrainingEnv(SerpentEnv):
    def __init__(self, schedule: Scheduler, profile: Profile) -> None:
        super().__init__(
            Difficulty.EASY, board=profile.board, max_transitions=profile.episode_limit
        )
        self.schedule = schedule
        self.positions: deque[Position] = deque(maxlen=150)

    def _begin(self, scenario: Scenario) -> tuple[Observation, Info]:
        self.active = Active(scenario=scenario, actions=[])
        self.difficulty = scenario.difficulty
        self.reward_sum = 0.0
        result = super().reset(seed=scenario.seed)
        self.positions.clear()
        self.positions.append(position(self.state))
        return result

    def reset(
        self, *, seed: int | None = None, options: Info | None = None
    ) -> tuple[Observation, Info]:
        # Ignore DummyVecEnv's worker-index seeds. Only the scheduler owns seeds.
        return self._begin(self.schedule.assign())

    def _advance(self, action: int) -> tuple[Observation, float, bool, bool, Info]:
        result = super().step(action)
        self.active.actions.append(action)
        self.reward_sum += result[1]
        self.positions.append(position(self.state))
        return result

    def restore(self, saved: Active) -> Observation:
        # Replay only the live episode, never through SB3 or the scheduler.
        obs, _ = self._begin(saved.scenario)
        for action in saved.actions:
            obs, _, terminal, truncated, _ = self._advance(action)
            if terminal or truncated:
                raise ValueError("Saved live episode is already finished")
        return obs

    def step(
        self, action: int | np.integer[Any]
    ) -> tuple[Observation, float, bool, bool, Info]:
        head = self.state.body[0]
        result = self._advance(int(action))
        _, _, terminal, truncated, info = result
        progress = self.schedule.progress
        progress.moves += int(self.state.body[0] != head)
        if terminal or truncated:
            progress.episodes.append(
                Episode(
                    **self.active.scenario.model_dump(),
                    score=self.state.score,
                    transitions=info["transitions"],
                    moves=info["moves"],
                    reward=self.reward_sum,
                    reason=info["end_reason"],
                    period=final_period(list(self.positions)),
                )
            )
        return result


def statistics(episodes: list[Episode]) -> Record:
    levels: Record = {}
    for difficulty in Difficulty:
        group = [e for e in episodes if e.difficulty == difficulty]
        if not group:
            continue
        scores = [e.score for e in group]
        levels[difficulty.value] = {
            "count": len(group),
            "mean_score": mean(scores),
            "median_score": median(scores),
            "max_score": max(scores),
            "zero_scores": scores.count(0),
            "reasons": dict(Counter(e.reason for e in group)),
            "mean_reward": mean(e.reward for e in group),
            "mean_length": mean(e.transitions for e in group),
            "cycles": sum(e.period is not None for e in group),
            "periods": dict(
                Counter(str(e.period) for e in group if e.period is not None)
            ),
        }
    return levels


def crossed(previous: int, current: int, interval: int) -> list[int]:
    return list(range((previous // interval + 1) * interval, current + 1, interval))


def stop_reasons(episodes: int, transitions: int, goal: int, cap: int) -> list[str]:
    return (["episodes"] if episodes >= goal else []) + (
        ["transitions"] if transitions >= cap else []
    )


def milestones(params: Parameters, previous: int, current: int) -> list[int]:
    return [m for m in params.tracking.generations if previous < m <= current]
