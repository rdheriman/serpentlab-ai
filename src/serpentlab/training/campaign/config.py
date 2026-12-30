import json
from pathlib import Path
from random import Random
from typing import Literal, Self

import yaml
from pydantic import BaseModel, ConfigDict, NonNegativeInt, PositiveInt, model_validator

from serpentlab.game import Board, Difficulty

from ..dqn import DQNConfig

type Quotas = tuple[NonNegativeInt, NonNegativeInt, NonNegativeInt]
type ProfileName = Literal["pilot", "campaign"]


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False)


class Profile(Settings):
    device: Literal["cpu"]
    threads: PositiveInt
    vector: Literal["DummyVecEnv"]
    envs: PositiveInt
    train_freq: Literal[1]
    gradient_steps: PositiveInt
    optimizer: Literal["Adam"]
    width: PositiveInt
    height: PositiveInt
    episode_limit: PositiveInt

    @property
    def board(self) -> Board:
        return Board(self.width, self.height)


class Network(Settings):
    seed: NonNegativeInt
    hidden_sizes: tuple[PositiveInt, PositiveInt]
    batch_size: PositiveInt
    buffer_size: PositiveInt
    learning_starts: NonNegativeInt
    learning_rate: float
    gamma: float
    target_update_interval: PositiveInt
    initial_epsilon: float
    final_epsilon: float
    exploration_steps: PositiveInt


class Plan(Settings):
    phases: tuple[Quotas, ...]
    first_seed: PositiveInt
    max_episodes: PositiveInt
    max_transitions: PositiveInt

    @property
    def totals(self) -> tuple[int, ...]:
        return tuple(sum(col) for col in zip(*self.phases, strict=True))

    def shuffled(self, seed: int) -> list[Difficulty]:
        rng = Random(seed)
        order: list[Difficulty] = []
        for quotas in self.phases:
            phase = [
                d for d, n in zip(Difficulty, quotas, strict=True) for _ in range(n)
            ]
            rng.shuffle(phase)
            order.extend(phase)
        return order


class Tracking(Settings):
    metrics_every: PositiveInt
    checkpoint_every: PositiveInt
    validation_every: PositiveInt
    generations: tuple[NonNegativeInt, ...]
    validation_seed: PositiveInt
    validation_count: PositiveInt


class Pilot(Settings):
    max_episodes: PositiveInt
    pause_after: PositiveInt
    validation_count: PositiveInt


class Parameters(Settings):
    profile: Profile
    dqn: Network
    plan: Plan
    tracking: Tracking
    pilot: Pilot

    @model_validator(mode="after")
    def consistent(self) -> Self:
        p, d, t = self.profile, self.dqn, self.tracking
        Board(p.width, p.height)
        if p.envs % p.gradient_steps or d.target_update_interval % p.envs:
            raise ValueError("Incompatible vector and update frequencies")
        if d.buffer_size // p.envs * p.envs < d.batch_size or d.seed >= 2**32:
            raise ValueError("Invalid buffer capacity or seed")
        if not (
            d.learning_rate > 0
            and 0 <= d.gamma <= 1
            and 0 <= d.final_epsilon <= d.initial_epsilon <= 1
        ):
            raise ValueError("Invalid learning or exploration settings")
        if sum(self.plan.totals) != self.plan.max_episodes or any(
            not sum(phase) for phase in self.plan.phases
        ):
            raise ValueError("Phase quotas must cover the episode budget")
        if self.plan.first_seed < 100_000 or (
            self.plan.first_seed + self.plan.max_episodes + 2 * p.envs >= 2**32
        ):
            raise ValueError("Training seeds must stay in the training partition")
        if (
            not 20_000
            <= t.validation_seed
            < t.validation_seed + t.validation_count
            <= 20_030
        ):
            raise ValueError("Invalid validation partition")
        if not (
            self.pilot.pause_after < self.pilot.max_episodes <= 100
            and self.pilot.validation_count <= t.validation_count
        ):
            raise ValueError("Invalid pilot limits")
        if (
            not t.generations
            or t.generations[0] != 0
            or t.generations != tuple(sorted(set(t.generations)))
            or t.generations[-1] > self.plan.max_episodes
        ):
            raise ValueError("Invalid generation milestones")
        return self

    def network(self) -> DQNConfig:
        p = self.profile
        return DQNConfig(
            **self.dqn.model_dump(),
            device=p.device,
            transitions_per_update=p.envs * p.train_freq // p.gradient_steps,
        )

    @classmethod
    def read(cls, path: Path = Path("params.yaml")) -> Self:
        return cls.model_validate_json(
            json.dumps(yaml.safe_load(path.read_text())), strict=True
        )
