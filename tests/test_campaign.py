import json
import sys
from collections import Counter
from pathlib import Path

import pytest
from pydantic import ValidationError

from serpentlab.game import Difficulty, Direction
from serpentlab.training.campaign.__main__ import arguments
from serpentlab.training.campaign.config import Parameters
from serpentlab.training.campaign.progression import (
    Episode,
    Position,
    Progress,
    Scheduler,
    TrainingEnv,
    crossed,
    final_period,
    milestones,
    statistics,
    stop_reasons,
)
from serpentlab.training.campaign.runner import load_order, prepared
from serpentlab.training.campaign.storage import directory, write_json
from serpentlab.training.campaign.validation import best
from serpentlab.training.dqn import DQNConfig


def test_default_budget_is_pilot(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["campaign", "train", "--name", "local"])
    args = arguments()
    assert not args.campaign and not args.confirm_long_run
    assert not args.resume
    params = Parameters.read()
    assert (params.pilot.pause_after, params.pilot.max_episodes) == (50, 100)
    assert params.plan.max_transitions == 5_000_000
    assert params.tracking.validation_seed == 20_000
    assert params.pilot.validation_count == 2


@pytest.mark.parametrize(
    "flags",
    [
        ["train", "--name", "local", "--campaign"],
        ["train", "--name", "local", "--confirm-long-run"],
        ["train", "--name", "local", "--pause", "--resume"],
        ["reproduce", "--campaign", "--confirm-long-run"],
        ["probe", "--name", "local", "--campaign"],
    ],
)
def test_reject_unsafe_invocations(
    monkeypatch: pytest.MonkeyPatch, flags: list[str]
) -> None:
    monkeypatch.setattr(sys, "argv", ["campaign", *flags])
    with pytest.raises(SystemExit) as err:
        arguments()
    assert err.value.code == 2


def test_profile_and_all_phase_boundaries(tmp_path: Path) -> None:
    params = Parameters.read()
    assert params.profile.envs == 32
    assert params.profile.threads == 1
    assert params.network() == DQNConfig(target_update_interval=1024)
    assert params.plan.totals == (4500, 4200, 3300)
    assert params.tracking.generations == (0, 100, 500, 1000, 2500, 5000, 8000, 12000)
    assert params.tracking.validation_count == 30
    path = tmp_path / "plan.json"
    write_json(path, prepared(params))
    order = load_order(params, path)
    assert order == params.plan.shuffled(42) != params.plan.shuffled(43)
    schedule = Scheduler(order, params.plan.first_seed, Progress())
    scenarios = [schedule.assign() for _ in range(12064)]
    assert [s.seed for s in scenarios] == list(range(100000, 112064))
    assert all(s.extra == (s.number > 12000) for s in scenarios)
    assert all(s.difficulty == Difficulty.HARD for s in scenarios[12000:])
    start = 0
    for end, counts in (
        (1000, (1000, 0, 0)),
        (3000, (1400, 600, 0)),
        (6000, (900, 1500, 600)),
        (9000, (600, 1200, 1200)),
        (12000, (600, 900, 1500)),
    ):
        phase = [s.difficulty for s in scenarios[start:end]]
        assert tuple(Counter(phase)[d] for d in Difficulty) == counts
        if start:
            assert phase != sorted(phase)
        start = end
    assert schedule.progress.assigned == 12064
    assert not schedule.progress.episodes
    write_json(path, {"order": []})
    with pytest.raises(ValueError, match="Stale"):
        load_order(params, path)


@pytest.mark.parametrize(
    ("group", "key", "value"),
    [
        ("plan", "first_seed", 20000),
        ("plan", "first_seed", 30000),
        ("plan", "max_episodes", 11999),
        ("profile", "envs", 0),
        ("profile", "gradient_steps", 7),
        ("dqn", "target_update_interval", 1000),
        ("dqn", "final_epsilon", -0.1),
        ("tracking", "validation_count", 31),
        ("tracking", "validation_seed", 30000),
        ("pilot", "max_episodes", 12000),
        ("pilot", "pause_after", 100),
        ("profile", "device", "cuda"),
        ("profile", "new", 1),
    ],
)
def test_invalid_parameters(group: str, key: str, value: str | float) -> None:
    data = Parameters.read().model_dump(mode="json")
    data[group][key] = value
    with pytest.raises(ValidationError):
        Parameters.model_validate_json(json.dumps(data), strict=True)


def test_no_reassignment_while_episode_is_active() -> None:
    schedule = Scheduler(list(Difficulty), 100000, Progress())
    first, second = (TrainingEnv(schedule, Parameters.read().profile) for _ in range(2))
    first.reset(seed=30000)
    second.reset(seed=20000)
    first.step(0)
    second.reset()
    assert second.difficulty == Difficulty.HARD
    assert first.difficulty == Difficulty.EASY
    assert first.active.scenario.seed == 100000
    assert schedule.progress.assigned == 3


def test_unique_triggers_and_stop_bounds() -> None:
    params = Parameters.read()
    assert milestones(params, -1, 0) == [0]
    for threshold in params.tracking.generations[1:]:
        assert milestones(params, threshold - 1, threshold + 31) == [threshold]
        assert not milestones(params, threshold + 31, threshold + 32)
    for interval in (100, 500, 1000):
        assert crossed(interval - 1, interval + 3, interval) == [interval]
        assert not crossed(interval + 3, interval + 4, interval)
        assert crossed(0, interval * 2, interval) == [interval, 2 * interval]
    assert not milestones(params, 11990, 11999)
    for n, t, reasons in (
        (11999, 4999968, []),
        (11999, 5000000, ["transitions"]),
        (12031, 4999968, ["episodes"]),
        (12002, 5000000, ["episodes", "transitions"]),
    ):
        assert (
            stop_reasons(n, t, params.plan.max_episodes, params.plan.max_transitions)
            == reasons
        )


@pytest.mark.parametrize("period", [1, 2, 4, 50, 51])
def test_final_cycles_compare_whole_position(period: int) -> None:
    loop: list[Position] = [(((n, 0),), Direction.NORTH, (3, 4)) for n in range(period)]
    assert final_period(loop * 3) == (period if period <= 50 else None)
    assert final_period(loop * 2) is None
    for altered in (
        (loop[-1][0], Direction.SOUTH, (3, 4)),
        (loop[-1][0], Direction.NORTH, None),
        (((1, 1), (2, 1)), Direction.NORTH, (3, 4)),
    ):
        assert final_period((loop * 3)[:-1] + [altered]) is None


def test_inactivity_is_not_automatically_a_cycle() -> None:
    episode = Episode(
        number=1,
        seed=100000,
        difficulty=Difficulty.HARD,
        extra=False,
        score=0,
        transitions=150,
        moves=150,
        reward=-1.298,
        reason="inactivity",
        period=None,
    )
    levels = statistics([episode])
    assert set(levels) == {Difficulty.HARD}
    assert levels[Difficulty.HARD]["cycles"] == 0
    assert levels[Difficulty.HARD]["reasons"] == {"inactivity": 1}


def test_best_uses_only_validation_with_two_tiebreakers() -> None:
    assert (
        best(
            [
                {"mean": avg, "inactivity_rate": rate, "milestone": m}
                for avg, rate, m in (
                    (2, 0, 0),
                    (3, 0.2, 100),
                    (3, 0.1, 2500),
                    (3, 0.1, 500),
                )
            ]
        )["milestone"]
        == 500
    )


def test_fresh_names_and_trusted_paths(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    with pytest.raises(ValueError):
        directory("../external", fresh=True)
    path = directory("pilot", fresh=True)
    with pytest.raises(FileExistsError):
        directory("pilot", fresh=True)
    (path.parent / "redirect").symlink_to(path.absolute())
    with pytest.raises(ValueError):
        directory("redirect", fresh=False)
