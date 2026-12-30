from contextlib import ExitStack, closing
from typing import Protocol

import numpy as np
import pytest
import torch
from numpy.typing import NDArray
from stable_baselines3.common.type_aliases import TrainFreq, TrainFrequencyUnit
from stable_baselines3.common.vec_env.base_vec_env import VecEnvObs
from torch import nn

from serpentlab.game import Difficulty
from serpentlab.training.dqn import DQNConfig, learn_transitions, make_dqn, make_vec_env
from serpentlab.training.environment import Info, SerpentEnv


class VectorEnv(Protocol):
    def step(
        self, actions: NDArray[np.int64]
    ) -> tuple[VecEnvObs, NDArray[np.float32], NDArray[np.bool_], list[Info]]: ...


def _vector_step(
    vec: VectorEnv, actions: NDArray[np.int64]
) -> tuple[NDArray[np.float32], NDArray[np.float32], NDArray[np.bool_], list[Info]]:
    observations, rewards, dones, infos = vec.step(actions)
    assert isinstance(observations, np.ndarray)
    assert observations.shape == (len(actions), 57)
    assert rewards.shape == dones.shape == actions.shape
    return observations, rewards, dones, infos


def test_vector_workers_match_independent_episodes() -> None:
    with ExitStack() as stack:
        vec = stack.enter_context(closing(make_vec_env(Difficulty.HARD, 4)))
        peers = [stack.enter_context(SerpentEnv(Difficulty.HARD)) for _ in range(4)]
        vec.seed(5)
        obs = vec.reset()
        assert isinstance(obs, np.ndarray) and obs.shape == (4, 57)
        for i, peer in enumerate(peers):
            expected, info = peer.reset(seed=5 + i)
            np.testing.assert_array_equal(obs[i], expected)
            assert vec.reset_infos[i] == info

        for tick in range(1, 5):
            actions = np.array([0, 1, 2, 1], dtype=np.int64)
            obs, rewards, dones, infos = _vector_step(vec, actions)
            for i, peer in enumerate(peers):
                expected, reward, terminal, truncated, info = peer.step(actions[i])
                assert rewards[i] == pytest.approx(reward)
                assert dones[i] == (terminal or truncated)
                assert infos[i]["transitions"] == info["transitions"]
                assert infos[i]["seed"] == info["seed"]
                if dones[i]:
                    assert not infos[i]["TimeLimit.truncated"]
                    np.testing.assert_array_equal(
                        infos[i]["terminal_observation"], expected
                    )
                    expected, info = peer.reset()
                    assert vec.reset_infos[i] == info
                np.testing.assert_array_equal(obs[i], expected)
            if tick == 3:
                np.testing.assert_array_equal(dones, [True, False, False, False])


def test_vector_time_limit_retains_final_observation() -> None:
    with closing(make_vec_env(Difficulty.EASY, 1, max_transitions=1)) as vec:
        vec.seed(0)
        vec.reset()
        obs, _, dones, infos = _vector_step(vec, np.array([0], dtype=np.int64))
        assert dones[0] and infos[0]["TimeLimit.truncated"]
        assert infos[0]["terminal_observation"][56] == pytest.approx(1 / 150)
        assert obs[0, 56] == 0 and vec.reset_infos[0]["transitions"] == 0


@pytest.mark.parametrize("workers,frequency", [(1, 4), (4, 1)])
def test_online_network_and_global_epsilon(workers: int, frequency: int) -> None:
    with closing(make_vec_env(Difficulty.MEDIUM, workers)) as vec:
        model = make_dqn(vec, DQNConfig())
        assert model.train_freq == TrainFreq(frequency, TrainFrequencyUnit.STEP)
        assert model.gradient_steps == 1
        assert isinstance(model.policy.optimizer, torch.optim.Adam)
        layers = list(model.q_net.modules())
        assert [type(m) for m in layers if isinstance(m, (nn.Linear, nn.ReLU))] == [
            nn.Linear,
            nn.ReLU,
            nn.Linear,
            nn.ReLU,
            nn.Linear,
        ]
        assert [
            (m.in_features, m.out_features) for m in layers if isinstance(m, nn.Linear)
        ] == [(57, 128), (128, 128), (128, 3)]
        assert sum(p.numel() for p in model.q_net.parameters()) == 24_323
        assert model.exploration_rate == 1.0
        for size in (4, 12, 16):
            learn_transitions(model, size)
            expected = 1.0 - 0.95 * model.num_timesteps / 300_000
            assert model.exploration_rate == pytest.approx(expected, abs=1e-12)
        assert model.num_timesteps == 32 and model.updates == 0


def test_epsilon_floor_survives_learning_in_blocks() -> None:
    with closing(make_vec_env(Difficulty.MEDIUM, 4)) as vec:
        model = make_dqn(vec, DQNConfig(exploration_steps=16, buffer_size=64))
        for expected in (0.7625, 0.525, 0.2875, 0.05, 0.05):
            learn_transitions(model, 4)
            assert model.exploration_rate == pytest.approx(expected)


def test_incompatible_collection_frequency() -> None:
    with closing(make_vec_env(Difficulty.EASY, 3)) as vec:
        with pytest.raises(ValueError, match="divide"):
            make_dqn(vec, DQNConfig())
