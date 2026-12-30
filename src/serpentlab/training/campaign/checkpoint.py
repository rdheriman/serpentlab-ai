"""Capture SB3 at a completed vector step, after replay insertion and training."""

import hashlib
import math
import random
from pathlib import Path
from typing import cast

import numpy as np
import torch
from stable_baselines3.common.buffers import ReplayBuffer

from ..dqn import TransitionDQN
from ..smoke import check_predictions
from .config import Parameters
from .progression import Progress, Record, TrainingEnv
from .storage import Identity, Snapshot, publish

_COLUMNS = (
    "observations",
    "next_observations",
    "actions",
    "rewards",
    "dones",
    "timeouts",
)


def replay(model: TransitionDQN) -> ReplayBuffer:
    if model.replay_buffer is None:
        raise ValueError("No replay buffer")
    return model.replay_buffer


def counters(model: TransitionDQN, progress: Progress, params: Parameters) -> Record:
    p, d = params.profile, params.dqn
    total = model.num_timesteps
    steps, remainder = divmod(total, p.envs)
    expected = p.gradient_steps * max(0, steps - d.learning_starts // p.envs)
    epsilon = d.initial_epsilon - (d.initial_epsilon - d.final_epsilon) * min(
        1, total / d.exploration_steps
    )
    buf = replay(model)
    capacity = buf.buffer_size * p.envs
    stored = buf.size() * p.envs
    if (
        remainder
        or model.updates != expected
        or model.episodes != len(progress.episodes)
        or progress.assigned != model.episodes + p.envs
        or not math.isclose(model.exploration_rate, epsilon)
        or stored != min(total, capacity)
        or buf.pos != steps % buf.buffer_size
        or buf.full != (total >= capacity)
    ):
        raise ValueError("Inconsistent learner, schedule or replay counters")
    if total <= capacity and model.episodes != np.count_nonzero(
        buf.dones[: buf.size()]
    ):
        raise ValueError("Replay end flags disagree with episode count")
    return {
        "vector_steps": steps,
        "transitions": total,
        "moves": progress.moves,
        "episodes": model.episodes,
        "updates": model.updates,
        "epsilon": model.exploration_rate,
        "capacity": capacity,
        "stored": stored,
        "assigned": progress.assigned,
        "extra": max(0, progress.assigned - params.plan.max_episodes),
        "in_progress": progress.assigned - model.episodes,
    }


def evidence(model: TransitionDQN) -> Record:
    check_predictions(model, model.last_observations)
    buf = replay(model)
    optimizer = model.policy.optimizer.state_dict()["state"]
    steps = {int(state["step"].item()) for state in optimizer.values()}
    if steps != ({model.updates} if model.updates else set()):
        raise ValueError("Unexpected Adam steps")

    def fingerprint(items: list[torch.Tensor]) -> str:
        digest = hashlib.sha256()
        for item in items:
            if not torch.isfinite(item).all():
                raise ValueError("Non-finite training state")
            digest.update(item.detach().numpy().tobytes())
        return digest.hexdigest()

    return {
        "online": fingerprint(list(model.q_net.parameters())),
        "target": fingerprint(list(model.q_net_target.parameters())),
        "adam_steps": model.updates,
        "adam": fingerprint([v for s in optimizer.values() for v in s.values()]),
        "replay": fingerprint(
            [torch.as_tensor(getattr(buf, k)[: buf.size()]) for k in _COLUMNS]
        ),
    }


def save(
    root: Path,
    identity: Identity,
    model: TransitionDQN,
    progress: Progress,
    lanes: list[TrainingEnv],
) -> Path:
    counters(model, progress, identity.params)
    snapshot = Snapshot(
        identity=identity,
        transitions=model.num_timesteps,
        updates=model.updates,
        epsilon=model.exploration_rate,
        progress=progress,
        active=[lane.active for lane in lanes],
    )
    buf = replay(model)
    algorithm, keys, pos, gaussian, cached = np.random.get_state(legacy=True)
    tensors: Record = {
        "policy": model.policy.state_dict(),
        "optimizer": model.policy.optimizer.state_dict(),
        "pos": buf.pos,
        "full": buf.full,
        "replay": {
            k: torch.as_tensor(getattr(buf, k)[: buf.size()]).clone() for k in _COLUMNS
        },
        "observations": torch.as_tensor(model.last_observations),
        "torch": torch.get_rng_state(),
        "random": random.getstate(),
        "numpy": (algorithm, keys.tolist(), pos, gaussian, cached),
        "actions": lanes[0].action_space.np_random.bit_generator.state,
        "evidence": evidence(model),
    }
    return publish(root, snapshot, tensors)


def restore(
    path: Path, saved: Snapshot, model: TransitionDQN, lanes: list[TrainingEnv]
) -> None:
    data: Record = torch.load(
        path / "training.pt", map_location="cpu", weights_only=True
    )
    model.policy.load_state_dict(data["policy"])
    model.policy.optimizer.load_state_dict(data["optimizer"])
    buf = replay(model)
    buf.pos, buf.full = data["pos"], data["full"]
    for key in _COLUMNS:
        column = data["replay"][key].numpy()
        target = getattr(buf, key)[: buf.size()]
        if target.shape != column.shape or target.dtype != column.dtype:
            raise ValueError("Incompatible replay buffer")
        np.copyto(target, column)

    observations = np.stack(
        [env.restore(state) for env, state in zip(lanes, saved.active, strict=True)]
    )
    if not np.array_equal(observations, data["observations"].numpy()):
        raise ValueError("Saved observations disagree with reconstructed games")
    model.restore_counters(
        saved.transitions,
        saved.updates,
        len(saved.progress.episodes),
        saved.epsilon,
        observations,
    )
    counters(model, saved.progress, saved.identity.params)
    if evidence(model) != data["evidence"]:
        raise ValueError("Restored weights, optimizer or replay differ")

    lanes[0].action_space.np_random.bit_generator.state = data["actions"]
    random.setstate(data["random"])
    algorithm, keys, pos, gaussian, cached = data["numpy"]
    np.random.set_state(
        (algorithm, np.array(keys, dtype=np.uint32), pos, gaussian, cached)
    )
    torch.set_rng_state(cast(torch.Tensor, data["torch"]))
