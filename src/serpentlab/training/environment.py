from typing import Any

import gymnasium as gym
import numpy as np

from serpentlab.game import Board, Difficulty, EndReason, Game, GameState

from .observation import OBSERVATION_SIZE, Observation, encode

type Info = dict[str, Any]
DEFAULT_LIMIT = 1_500


def outcome(
    before: GameState, after: GameState, *, at_limit: bool
) -> tuple[float, bool, bool]:
    """Return one reward and the Gymnasium termination and truncation flags."""
    if after.done and after.end_reason is not EndReason.WIN:
        reward = -1.0
    else:
        reward = 1.0 if after.score > before.score else -0.002
    return reward, after.done, at_limit and not after.done


class SerpentEnv(gym.Env[Observation, np.int64]):
    """One raw environment. Only the vector manager may auto-reset episodes."""

    def __init__(
        self,
        difficulty: Difficulty,
        *,
        board: Board | None = None,
        max_transitions: int | None = DEFAULT_LIMIT,
    ) -> None:
        super().__init__()
        if max_transitions is not None and (
            type(max_transitions) is not int or max_transitions < 1
        ):
            raise ValueError("max_transitions must be positive or None")
        self.difficulty = Difficulty(difficulty)
        self.board = board if board is not None else Board()
        self.max_transitions = max_transitions
        self.metadata = {"render_modes": []}
        self.action_space = gym.spaces.Discrete[np.int64](3)
        self.observation_space = gym.spaces.Box(
            -1, 1, shape=(OBSERVATION_SIZE,), dtype=np.float32
        )
        self._game: Game | None = None
        self._truncated = False

    @property
    def state(self) -> GameState:
        if self._game is None:
            raise gym.error.ResetNeeded("Call reset() before reading the state")
        return self._game.state

    def _info(self) -> Info:
        reason = self.state.end_reason
        end_reason = reason.value if reason is not None else None
        return {
            "score": self.state.score,
            "difficulty": self.difficulty.value,
            "seed": self._seed,
            "transitions": self._transitions,
            "moves": self._moves,
            "end_reason": "transition_limit" if self._truncated else end_reason,
        }

    def reset(
        self, *, seed: int | None = None, options: Info | None = None
    ) -> tuple[Observation, Info]:
        super().reset(seed=seed)
        effective = seed if seed is not None else int(self.np_random.integers(2**32))
        self._game = Game(self.difficulty, effective, board=self.board)
        self._seed = effective
        self._transitions = self._moves = 0
        self._truncated = False
        return encode(self.state), self._info()

    def step(
        self, action: int | np.integer[Any]
    ) -> tuple[Observation, float, bool, bool, Info]:
        if self._game is None or self.state.done or self._truncated:
            raise gym.error.ResetNeeded("Call reset() before taking another action")
        before = self.state
        if isinstance(action, np.integer):
            if action.dtype.kind not in ("i", "u"):
                raise ValueError("Expected an integer action")
            action = int(action)
        after = self._game.step(action)
        self._transitions += 1
        self._moves += int(before.body[0] != after.body[0])
        reward, terminated, self._truncated = outcome(
            before, after, at_limit=self._transitions == self.max_transitions
        )
        return encode(after), reward, terminated, self._truncated, self._info()
