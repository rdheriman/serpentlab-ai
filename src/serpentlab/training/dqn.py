from dataclasses import dataclass
from functools import partial
from typing import Protocol

import numpy as np
from stable_baselines3 import DQN
from stable_baselines3.common.callbacks import BaseCallback
from stable_baselines3.common.utils import ConstantSchedule
from stable_baselines3.common.vec_env import DummyVecEnv
from torch import nn, optim

from serpentlab.game import Board, Difficulty

from .environment import DEFAULT_LIMIT, SerpentEnv
from .observation import Observation


@dataclass(frozen=True, slots=True)
class DQNConfig:
    hidden_sizes: tuple[int, ...] = (128, 128)
    learning_rate: float = 0.0005
    gamma: float = 0.99
    buffer_size: int = 50_000
    batch_size: int = 64
    learning_starts: int = 1_024
    target_update_interval: int = 1_000
    transitions_per_update: int = 4
    initial_epsilon: float = 1.0
    final_epsilon: float = 0.05
    exploration_steps: int = 300_000
    seed: int = 42
    device: str = "cpu"


class TransitionDQN(DQN):
    """Use a fixed global exploration horizon across successive learn calls."""

    exploration_steps: int
    num_timesteps: int
    _episode_num: int

    def _on_step(self) -> None:
        # SB3 has already incremented num_timesteps by the number of workers.
        # Supply this step's value to its normal target update and logging hook.
        remaining = max(0.0, 1 - self.num_timesteps / self.exploration_steps)
        span = self.exploration_initial_eps - self.exploration_final_eps
        self.exploration_schedule = ConstantSchedule(
            self.exploration_final_eps + span * remaining
        )
        super()._on_step()

    @property
    def updates(self) -> int:
        return self._n_updates

    @property
    def episodes(self) -> int:
        return self._episode_num

    @property
    def last_observations(self) -> Observation:
        if not isinstance(self._last_obs, np.ndarray):
            raise RuntimeError("No live observations")
        return self._last_obs

    def restore_counters(
        self,
        transitions: int,
        updates: int,
        episodes: int,
        epsilon: float,
        observations: Observation,
    ) -> None:
        """Restore a completed rollout, including the target network clock."""
        self.num_timesteps = transitions
        self._n_calls = transitions // self.n_envs
        self._n_updates = updates
        self._episode_num = episodes
        self.exploration_rate = epsilon
        self.exploration_schedule = ConstantSchedule(epsilon)
        self._last_obs = observations


class _Learner(Protocol):
    """Typed subset of SB3's learn interface used by training runs."""

    def learn(
        self,
        total_timesteps: int,
        *,
        callback: BaseCallback | None = None,
        reset_num_timesteps: bool = True,
    ) -> DQN: ...


def learn_transitions(
    model: _Learner, transitions: int, *, callback: BaseCallback | None = None
) -> None:
    """Collect an additional block without resetting the global exploration clock."""
    model.learn(transitions, callback=callback, reset_num_timesteps=False)


def make_vec_env(
    difficulty: Difficulty,
    n_envs: int,
    *,
    board: Board | None = None,
    max_transitions: int | None = DEFAULT_LIMIT,
) -> DummyVecEnv:
    if n_envs < 1:
        raise ValueError("At least one environment is required")
    return DummyVecEnv(
        [
            partial(
                SerpentEnv, difficulty, board=board, max_transitions=max_transitions
            )
            for _ in range(n_envs)
        ]
    )


def update_cadence(n_envs: int, transitions_per_update: int) -> tuple[int, int]:
    """Return vector steps and gradient steps for one collection cycle."""
    if n_envs < 1 or transitions_per_update < 1:
        raise ValueError("Both counts must be positive")
    if transitions_per_update % n_envs == 0:
        return transitions_per_update // n_envs, 1
    if n_envs % transitions_per_update == 0:
        return 1, n_envs // transitions_per_update
    raise ValueError("One count must divide the other")


def make_dqn(env: DummyVecEnv, config: DQNConfig) -> TransitionDQN:
    frequency, gradients = update_cadence(env.num_envs, config.transitions_per_update)
    if config.exploration_steps < 1:
        raise ValueError("exploration_steps must be positive")
    model = TransitionDQN(
        "MlpPolicy",
        env,
        policy_kwargs={
            "net_arch": list(config.hidden_sizes),
            "activation_fn": nn.ReLU,
            "optimizer_class": optim.Adam,
        },
        learning_rate=config.learning_rate,
        gamma=config.gamma,
        buffer_size=config.buffer_size,
        batch_size=config.batch_size,
        learning_starts=config.learning_starts,
        target_update_interval=config.target_update_interval,
        train_freq=frequency,
        gradient_steps=gradients,
        exploration_initial_eps=config.initial_epsilon,
        exploration_final_eps=config.final_epsilon,
        seed=config.seed,
        device=config.device,
    )
    model.exploration_steps = config.exploration_steps
    model.exploration_rate = config.initial_epsilon
    return model
