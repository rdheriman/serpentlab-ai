"""Run a short, independently seeded CPU learning check outside the test suite."""

import argparse
import json
import math
from contextlib import closing

import numpy as np
import torch
from stable_baselines3.common.callbacks import BaseCallback
from torch.nn.utils import parameters_to_vector

from serpentlab.game import Difficulty

from .dqn import DQNConfig, TransitionDQN, learn_transitions, make_dqn, make_vec_env
from .observation import OBSERVATION_SIZE, Observation

_TRANSITIONS = 4_096


class LossCheck(BaseCallback):
    """Read each SB3 training loss before the next rollout can clear the logger."""

    def __init__(self) -> None:
        super().__init__()
        self.count = 0
        self.last = math.nan

    def _on_step(self) -> bool:
        return True

    def _on_rollout_start(self) -> None:
        self._record_loss()

    def _on_training_end(self) -> None:
        self._record_loss()

    def _record_loss(self) -> None:
        values = self.logger.name_to_value
        if "train/loss" in values:
            self.last = float(values["train/loss"])
            if not math.isfinite(self.last):
                raise ArithmeticError("Non-finite training loss")
            self.count += 1


def check_predictions(model: TransitionDQN, observations: Observation) -> None:
    device = next(model.q_net.parameters()).device
    with torch.no_grad():
        q_values: torch.Tensor = model.q_net(
            torch.as_tensor(observations, device=device)
        )
    if not torch.isfinite(q_values).all() or q_values.shape != (len(observations), 3):
        raise ArithmeticError("Invalid online Q values")
    actions, _ = model.predict(observations, deterministic=True)
    if not np.array_equal(actions, q_values.argmax(dim=1).cpu().numpy()):
        raise AssertionError("Deterministic predictions differ from greedy actions")


def copy_weights(model: TransitionDQN) -> dict[str, torch.Tensor]:
    return {
        name: value.detach().clone()
        for name, value in model.q_net.named_parameters()
        if name.endswith(".weight")
    }


def check_weights(model: TransitionDQN, initial: dict[str, torch.Tensor]) -> float:
    if not all(torch.isfinite(p).all() for p in model.policy.parameters()):
        raise ArithmeticError("Non-finite model parameters")
    change = max(
        float((value.detach() - initial[name]).abs().max())
        for name, value in model.q_net.named_parameters()
        if name in initial
    )
    if not math.isfinite(change) or change <= 0:
        raise AssertionError("No finite change in online weights")
    return change


def run(n_envs: int) -> dict[str, int | float | str]:
    config = DQNConfig()
    torch.set_num_threads(1)
    with closing(make_vec_env(Difficulty.MEDIUM, n_envs)) as env:
        model = make_dqn(env, config)
        initial = copy_weights(model)
        losses = LossCheck()
        learn_transitions(model, _TRANSITIONS, callback=losses)
        buffer = model.replay_buffer
        if buffer is None:
            raise AssertionError("Missing replay buffer")
        stored = buffer.size() * n_envs
        expected = (
            _TRANSITIONS - config.learning_starts
        ) // config.transitions_per_update
        if model.num_timesteps != _TRANSITIONS or stored != _TRANSITIONS:
            raise AssertionError("Unexpected transition or buffer count")
        if model.episodes != np.count_nonzero(buffer.dones[: buffer.size()]):
            raise AssertionError("Episode count disagrees with the replay buffer")
        if model.updates != expected or losses.count != expected:
            raise AssertionError("Unexpected gradient or loss count")
        epsilon = config.initial_epsilon - (
            (config.initial_epsilon - config.final_epsilon)
            * _TRANSITIONS
            / config.exploration_steps
        )
        if not math.isclose(model.exploration_rate, epsilon):
            raise AssertionError("Unexpected exploration rate")
        final = parameters_to_vector(model.q_net.parameters()).detach()
        change = check_weights(model, initial)
        observations = buffer.observations[: buffer.size()].reshape(
            stored, OBSERVATION_SIZE
        )
        check_predictions(model, observations)
        return {
            "device": str(final.device),
            "threads": torch.get_num_threads(),
            "envs": n_envs,
            "transitions": model.num_timesteps,
            "episodes": model.episodes,
            "buffer_transitions": stored,
            "updates": model.updates,
            "epsilon": model.exploration_rate,
            "last_loss": losses.last,
            "max_abs_weight_change": change,
            "online_parameters": final.numel(),
        }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--envs", type=int, choices=(1, 4), required=True)
    args = parser.parse_args()
    print(json.dumps(run(args.envs), allow_nan=False, indent=2))


if __name__ == "__main__":
    main()
