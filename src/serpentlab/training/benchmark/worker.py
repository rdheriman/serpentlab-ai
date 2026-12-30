"""One fresh process per trial. Only this module loads the learning stack."""

import json
import os
import platform
import resource
import sys
from contextlib import closing
from dataclasses import asdict
from importlib.metadata import version
from time import perf_counter

import torch
from stable_baselines3.common.type_aliases import TrainFreq
from torch.version import cuda as cuda_version

from serpentlab.game import Difficulty

from ..dqn import DQNConfig, TransitionDQN, learn_transitions, make_dqn, make_vec_env
from ..observation import OBSERVATION_SIZE
from ..smoke import LossCheck, check_predictions, check_weights, copy_weights
from . import (
    TARGET_INTERVAL,
    THREAD_VARS,
    WINDOWS,
    Record,
    Trial,
    check_window,
    require_device,
    throughput,
)


class WindowCheck(LossCheck):
    def __init__(self, agent: TransitionDQN) -> None:
        super().__init__()
        self.agent = agent
        self.low = self.high = agent.exploration_rate

    def _on_step(self) -> bool:
        # SB3 calls this before advancing the schedule for the next action.
        rate = self.agent.exploration_rate
        self.low = min(self.low, rate)
        self.high = max(self.high, rate)
        return True


def _window(model: TransitionDQN, name: str, count: int, cuda: bool) -> Record:
    timed = name != "warmup"
    if name == "B":
        # Only this disposable model changes. Its next _on_step sees a zero span.
        model.exploration_initial_eps = model.exploration_final_eps
        model.exploration_rate = model.exploration_final_eps
    start, updates, episodes = model.num_timesteps, model.updates, model.episodes
    initial = copy_weights(model)
    checks = WindowCheck(model)
    if cuda:
        torch.cuda.synchronize()
    begin = perf_counter()
    learn_transitions(model, count, callback=checks)
    if cuda:
        torch.cuda.synchronize()
    elapsed = perf_counter() - begin

    check_window(name, model.num_timesteps, model.updates, model.exploration_rate)
    if name == "B" and (checks.low, checks.high) != (0.05, 0.05):
        raise AssertionError("Exploration changed within B")
    if checks.count * model.gradient_steps != model.updates - updates:
        raise AssertionError("Missing rollout losses")
    buffer = model.replay_buffer
    if buffer is None or buffer.size() * model.n_envs != model.num_timesteps:
        raise AssertionError("Unexpected replay buffer size")
    change = check_weights(model, initial)
    # A bounded sample spread over the buffer keeps checks outside the timer.
    obs = buffer.observations[: buffer.size()].reshape(-1, OBSERVATION_SIZE)
    check_predictions(model, obs[:: max(1, len(obs) // 256)])
    transitions = model.num_timesteps - start
    return {
        "transitions": transitions,
        "total_transitions": model.num_timesteps,
        "updates": model.updates - updates,
        "total_updates": model.updates,
        "episodes": model.episodes - episodes,
        "last_loss": checks.last,
        "epsilon": model.exploration_rate,
        "epsilon_used_range": [checks.low, checks.high],
        "max_abs_weight_change": change,
        "finite_q": True,
        "seconds": elapsed if timed else None,
        "transitions_s": throughput(transitions, elapsed) if timed else None,
    }


def run(trial: Trial) -> Record:
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    cuda = trial.device == "cuda"
    available = torch.cuda.is_available()
    if cuda:
        if not available:
            raise RuntimeError("CUDA unavailable, refusing CPU fallback")
        a = torch.arange(4, dtype=torch.float32, device="cuda")
        value = a @ a
        torch.cuda.synchronize()
        if value.item() != 14:
            raise ArithmeticError("CUDA preflight calculation failed")
    config = DQNConfig(
        seed=trial.seed,
        device=trial.device,
        batch_size=trial.batch,
        target_update_interval=TARGET_INTERVAL,
    )
    with closing(make_vec_env(Difficulty.MEDIUM, trial.envs)) as env:
        model = make_dqn(env, config)
        actual = str(next(model.q_net.parameters()).device)
        require_device(trial.device, actual)
        if not isinstance(model.train_freq, TrainFreq):
            raise AssertionError("Uninitialized collection cadence")
        params = sum(p.numel() for p in model.q_net.parameters())
        if params != 24_323:
            raise AssertionError("Unexpected online network size")
        windows = {name: _window(model, name, size, cuda) for name, size in WINDOWS}
        return {
            "status": "ok",
            "windows": windows,
            "config": asdict(config),
            "device_actual": actual,
            "parameters": params,
            "train_freq": model.train_freq.frequency,
            "gradient_steps": model.gradient_steps,
            "difficulty": Difficulty.MEDIUM.value,
            "board": [15, 15],
            "instance_seeds": list(range(trial.seed, trial.seed + trial.envs)),
            "python": platform.python_version(),
            "torch": torch.__version__,
            "versions": {
                k: version(k) for k in ("numpy", "gymnasium", "stable-baselines3")
            },
            "threads": torch.get_num_threads(),
            "interop": torch.get_num_interop_threads(),
            "native": {key: os.environ[key] for key in THREAD_VARS},
            "cuda_version": cuda_version,
            "cuda_available": available,
            "gpu": torch.cuda.get_device_name() if cuda else None,
            "allocated_mib": torch.cuda.max_memory_allocated() / 2**20
            if cuda
            else None,
            "reserved_mib": torch.cuda.max_memory_reserved() / 2**20 if cuda else None,
            "rss_peak_mib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
        }


if __name__ == "__main__":
    try:
        result = run(Trial(**json.loads(sys.argv[1])))
    except (MemoryError, torch.OutOfMemoryError) as exc:
        result = {"status": "memory", "error": str(exc)}
    except Exception as exc:
        result = {"status": "failed", "error": f"{type(exc).__name__}: {exc}"}
    print(json.dumps(result, allow_nan=False))
