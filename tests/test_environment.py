from dataclasses import replace
from typing import Protocol, cast

import numpy as np
import pytest
from gymnasium.error import ResetNeeded
from gymnasium.utils import env_checker as gym_checker
from stable_baselines3.common import env_checker as sb3_checker

from serpentlab.game import Action, Board, Difficulty, Direction, EndReason, Game, step
from serpentlab.training.environment import SerpentEnv, outcome
from serpentlab.training.observation import encode


class EnvChecker(Protocol):
    def check_env(self, env: SerpentEnv, *, skip_render_check: bool) -> None: ...


@pytest.mark.parametrize("checker", [gym_checker, sb3_checker], ids=["gym", "sb3"])
@pytest.mark.parametrize("difficulty", list(Difficulty))
def test_raw_contract(difficulty: Difficulty, checker: EnvChecker) -> None:
    with SerpentEnv(difficulty) as env:
        checker.check_env(env, skip_render_check=True)


@pytest.mark.parametrize("difficulty", list(Difficulty))
def test_seeds_and_observation_ownership(difficulty: Difficulty) -> None:
    board = Board(19, 13)
    with SerpentEnv(difficulty, board=board) as env:
        with pytest.raises(ResetNeeded):
            env.step(0)
        obs, info = env.reset(seed=42, options={})
        initial = Game(difficulty, 42, board=board).state
        assert env.state == initial
        assert info == {
            "difficulty": difficulty.value,
            "seed": 42,
            "score": 0,
            "transitions": 0,
            "moves": 0,
            "end_reason": None,
        }
        assert obs.shape == (57,) and obs.dtype == np.float32
        assert np.isfinite(obs).all() and env.observation_space.contains(obs)
        obs.fill(1)
        reset, _ = env.reset(seed=42)
        np.testing.assert_array_equal(reset, encode(initial))
        assert not np.shares_memory(obs, reset)
        seeds = [env.reset()[1]["seed"] for _ in range(3)]
        assert len(set(seeds)) == 3
        assert env.state == Game(difficulty, seeds[-1], board=board).state
        env.reset(seed=42)
        assert [env.reset()[1]["seed"] for _ in range(3)] == seeds


@pytest.mark.parametrize("x,y", [(0, 0), (18, 0), (0, 12), (18, 12)])
def test_corner_view_tail_and_offscreen_target(x: int, y: int) -> None:
    dx, dy = (1 if x == 0 else -1), (1 if y == 0 else -1)
    state = replace(
        Game(Difficulty.EASY, 0, board=Board(19, 13)).state,
        body=((x, y), (x + dx, y), (x + 2 * dx, y)),
        direction=Direction.WEST if x == 0 else Direction.EAST,
        target=(18 - x, 12 - y),
        since=75,
    )
    obs = encode(state)
    view = obs[:49].reshape(7, 7)
    assert (view == -1).sum() == 35  # 33 outside, neck and tail
    assert view[3, 3] == 0 and view[3, 3 + 2 * dx] == -1
    assert view[3 + dy, 3] == 0 and view[3 - dy, 3] == -1
    assert not (view == 1).any()
    np.testing.assert_array_equal(
        obs[53:], np.array([dx * 18 / 19, dy * 12 / 13, 3 / 247, 0.5], dtype=np.float32)
    )


@pytest.mark.parametrize(
    "invalid",
    [True, np.bool_(True), np.timedelta64(1, "s"), 1.0, "1", -1, np.int8(3), None],
)
def test_invalid_actions_are_atomic(invalid: object) -> None:
    with SerpentEnv(Difficulty.EASY) as env:
        env.reset(seed=0)
        before = env.state
        with pytest.raises(ValueError):
            env.step(cast(int, invalid))
        assert env.state is before
        _, reward, terminated, truncated, info = env.step(np.int32(0))
        assert (reward, terminated, truncated) == (-0.002, False, False)
        assert info["transitions"] == info["moves"] == 1


@pytest.mark.parametrize(
    "difficulty,seed,limit,reason",
    [
        (Difficulty.EASY, 0, 8, EndReason.OUT_OF_BOUNDS),
        (Difficulty.HARD, 5, 3, EndReason.OBSTACLE),
    ],
)
def test_collision_precedes_limit(
    difficulty: Difficulty, seed: int, limit: int, reason: EndReason
) -> None:
    with SerpentEnv(difficulty, max_transitions=limit) as env:
        env.reset(seed=seed)
        for _ in range(limit - 1):
            env.step(0)
        before = env.state
        obs, reward, terminated, truncated, info = env.step(np.uint8(0))
        assert (reward, terminated, truncated) == (-1.0, True, False)
        assert info["end_reason"] == reason and info["moves"] == limit - 1
        assert info["transitions"] == limit
        np.testing.assert_array_equal(obs, encode(before))
        with pytest.raises(ResetNeeded):
            env.step(0)


def test_inactivity_is_terminal_even_at_limit() -> None:
    with SerpentEnv(Difficulty.MEDIUM, max_transitions=150) as env:
        env.reset(seed=0)
        for _ in range(149):
            assert env.step(Action.RIGHT)[1:4] == (-0.002, False, False)
        obs, reward, terminated, truncated, info = env.step(Action.RIGHT)
        assert obs[56] == 1 and info["end_reason"] == EndReason.INACTIVITY
        assert (reward, terminated, truncated) == (-1.0, True, False)
        with pytest.raises(ResetNeeded):
            env.step(0)


@pytest.mark.parametrize("seed,reward", [(0, -0.002), (21, 1.0)])
def test_limit_preserves_action_reward(seed: int, reward: float) -> None:
    with SerpentEnv(Difficulty.HARD, max_transitions=1) as env:
        env.reset(seed=seed)
        _, actual, terminated, truncated, info = env.step(np.int64(0))
        assert (actual, terminated, truncated) == (reward, False, True)
        assert info["end_reason"] == "transition_limit"
        assert not env.state.done
        with pytest.raises(ResetNeeded):
            env.step(0)
        assert env.reset(seed=seed)[1]["transitions"] == 0


def test_collection_at_149_and_self_collision() -> None:
    before = replace(Game(Difficulty.HARD, 21).state, since=149)
    assert encode(before)[25] == 1
    after = step(before, 0)
    assert after.since == 0 and outcome(before, after, at_limit=False) == (
        1,
        False,
        False,
    )
    curved = replace(
        Game(Difficulty.EASY, 9007).state,
        body=((2, 2), (1, 2), (1, 3), (2, 3), (3, 3)),
        score=2,
    )
    hit = step(curved, Action.RIGHT)
    assert hit.end_reason is EndReason.SELF_COLLISION
    assert outcome(curved, hit, at_limit=True) == (-1, True, False)


def test_last_target_and_victory_observation() -> None:
    with SerpentEnv(Difficulty.EASY, board=Board(6, 4), max_transitions=None) as env:
        env.reset(seed=0)
        for turn in "SSRRSSSSRSSRSSSSRRSSSLLS" * 21:
            obs, reward, terminated, truncated, info = env.step("SLR".index(turn))
            if terminated:
                assert not truncated and reward == 1.0
                assert info["end_reason"] == EndReason.WIN and info["score"] == 21
                assert env.state.target is None and env.observation_space.contains(obs)
                np.testing.assert_array_equal(obs[53:], [0, 0, 1, 0])
                return
        pytest.fail("Expected a full board")
