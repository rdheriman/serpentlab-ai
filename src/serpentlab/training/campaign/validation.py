"""Evaluate greedy policies on reserved scenarios, outside the vector learner."""

from collections import Counter, deque
from contextlib import closing
from pathlib import Path
from shutil import copyfile
from statistics import mean
from tempfile import TemporaryDirectory

import torch

from serpentlab.game import Difficulty, EndReason

from ..dqn import TransitionDQN
from ..environment import SerpentEnv
from .config import Parameters, ProfileName
from .progression import (
    Position,
    Progress,
    Record,
    crossed,
    final_period,
    milestones,
    position,
)
from .storage import digest


def validate(model: TransitionDQN, params: Parameters, mode: ProfileName) -> Record:
    profile, tracking = params.profile, params.tracking
    count = (
        params.pilot.validation_count if mode == "pilot" else tracking.validation_count
    )
    scores: dict[str, list[int]] = {}
    reasons: Counter[str] = Counter()
    periods: Counter[str] = Counter()
    for level in Difficulty:
        with closing(
            SerpentEnv(
                level, board=profile.board, max_transitions=profile.episode_limit
            )
        ) as env:
            scores[level.value] = []
            for seed in range(
                tracking.validation_seed, tracking.validation_seed + count
            ):
                observation, _ = env.reset(seed=seed)
                history: deque[Position] = deque([position(env.state)], maxlen=150)
                while True:
                    action, _ = model.predict(observation, deterministic=True)
                    observation, _, done, truncated, info = env.step(int(action.item()))
                    history.append(position(env.state))
                    if done or truncated:
                        scores[level.value].append(env.state.score)
                        reasons[info["end_reason"]] += 1
                        period = final_period(list(history))
                        if period is not None:
                            periods[str(period)] += 1
                        break
    averages = {key: mean(values) for key, values in scores.items()}
    total = count * len(scores)
    return {
        "first_seed": tracking.validation_seed,
        "per_level": count,
        "scores": scores,
        "averages": averages,
        # Equal sample sizes. Compare integer totals before rounding the mean.
        "mean": sum(map(sum, scores.values())) / total,
        "inactivity_rate": reasons[EndReason.INACTIVITY.value] / total,
        "reasons": dict(reasons),
        "periods": dict(periods),
        "cycles": periods.total(),
    }


def best(catalogue: list[Record]) -> Record:
    return min(
        catalogue,
        key=lambda row: (-row["mean"], row["inactivity_rate"], row["milestone"]),
    )


def archive(root: Path, model: TransitionDQN, label: str) -> Record:
    folder = root / "generations"
    folder.mkdir(exist_ok=True)
    target = folder / f"{label}.pt"
    with TemporaryDirectory(dir=folder) as tmp:
        candidate = Path(tmp) / target.name
        torch.save(model.q_net.state_dict(), candidate)
        checksum = digest(candidate)
        if target.exists():
            if digest(target) != checksum:
                raise ValueError("Generation already exists with different weights")
        else:
            candidate.rename(target)
    return {"file": str(target.relative_to(root)), "sha256": checksum}


def select_models(root: Path, evaluations: list[Record]) -> Record:
    """Keep independent best and final weights even when the same policy wins."""
    selection: Record = {}
    for label, row in (("best", best(evaluations)), ("last", evaluations[-1])):
        target = root / f"{label}.pt"
        with TemporaryDirectory(dir=root) as tmp:
            staged = Path(tmp) / target.name
            copyfile(root / row["file"], staged)
            if digest(staged) != row["sha256"]:
                raise ValueError("Invalid validation weights")
            staged.replace(target)
        selection[label] = {
            key: row[key]
            for key in ("file", "sha256", "milestone", "episodes", "transitions")
        }
    return selection


def evaluate_due(
    root: Path,
    model: TransitionDQN,
    params: Parameters,
    mode: ProfileName,
    previous: int,
    progress: Progress,
    *,
    final: bool = False,
) -> None:
    current = model.episodes
    due = milestones(params, previous, current)
    regular = crossed(max(0, previous), current, params.tracking.validation_every)
    if not due and not regular and not final:
        return
    result = {
        "episodes": current,
        "transitions": model.num_timesteps,
        **validate(model, params, mode),
    }
    for milestone in due:
        progress.catalogue.append(
            {**result, "milestone": milestone, **archive(root, model, f"G{milestone}")}
        )
    if due:
        candidate = progress.catalogue[-len(due)]
    else:
        # A periodic or capped state is eligible without inventing a generation.
        candidate = {
            **result,
            "milestone": regular[0] if regular else current,
            **archive(root, model, f"V{model.num_timesteps}"),
        }
    progress.evaluations.append({**candidate, "regular": regular, "generations": due})
