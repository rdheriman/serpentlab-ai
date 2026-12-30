"""Small real SB3 blocks. No pilot or long campaign in the test suite."""

import random
from pathlib import Path

import numpy as np
import pytest
import torch

from serpentlab.game import Difficulty
from serpentlab.training.campaign.checkpoint import (
    counters,
    evidence,
    replay,
    restore,
    save,
)
from serpentlab.training.campaign.config import Parameters
from serpentlab.training.campaign.progression import Progress, Scheduler
from serpentlab.training.campaign.runner import learner
from serpentlab.training.campaign.storage import (
    Identity,
    digest,
    latest,
    valid_snapshots,
)
from serpentlab.training.campaign.validation import evaluate_due, select_models


def miniature() -> Parameters:
    data = Parameters.read().model_dump()
    data["profile"].update(envs=3, gradient_steps=1, episode_limit=1)
    data["dqn"].update(
        target_update_interval=6,
        buffer_size=6,
        batch_size=3,
        learning_starts=3,
        exploration_steps=10,
    )
    data["plan"].update(phases=((1, 1, 1),) * 3, max_episodes=9)
    data["tracking"].update(generations=(0, 5, 9), validation_every=5)
    data["pilot"].update(max_episodes=9, pause_after=5, validation_count=1)
    return Parameters.model_validate(data)


def test_simultaneous_reset_wraparound_and_resume(tmp_path: Path) -> None:
    params = miniature()
    identity = Identity(
        name="tiny",
        mode="pilot",
        run_id="local",
        params=params,
        packages={},
        source="test",
        git={},
    )
    order = params.plan.shuffled(params.dqn.seed)
    schedule = Scheduler(order, params.plan.first_seed, Progress())
    with learner(schedule, params) as session:
        progress, model = session.progress, session.model
        assert len({id(env) for env in session.lanes}) == 3
        evaluate_due(tmp_path, model, params, "pilot", -1, progress)
        assert not progress.assigned
        session.advance(params)
        assert model.episodes == 3 and progress.assigned == 6
        assert {e.difficulty for e in progress.episodes} == set(Difficulty)
        first = save(tmp_path, identity, model, progress, session.lanes)
        session.advance(params)
        before_validation = evidence(model)
        evaluate_due(tmp_path, model, params, "pilot", 3, progress)
        assert before_validation == evidence(model)
        assert [e["milestone"] for e in progress.catalogue] == [0, 5]
        assert progress.catalogue[-1]["episodes"] == 6
        assert len(progress.evaluations) == 2
        second = save(tmp_path, identity, model, progress, session.lanes)
        session.advance(params)
        expected = evidence(model)
        assert expected["adam_steps"] == 2
        assert model.exploration_rate == pytest.approx(0.145)
    path, saved = latest(tmp_path, identity)
    assert path == second
    schedule = Scheduler(order, params.plan.first_seed, saved.progress)
    with learner(schedule, params) as resumed:
        restore(path, saved, resumed.model, resumed.lanes)
        assert evidence(resumed.model) == before_validation
        resumed.advance(params)
        assert evidence(resumed.model) == expected
        assert resumed.progress.episodes == progress.episodes
        evaluate_due(tmp_path, resumed.model, params, "pilot", 6, resumed.progress)
        assert [e["milestone"] for e in resumed.progress.catalogue] == [0, 5, 9]
        assert all(lane.active.scenario.extra for lane in resumed.lanes)
        counts = counters(resumed.model, resumed.progress, params)
        assert counts["stored"] == 6
        assert counts["extra"] == counts["in_progress"] == 3
        third = save(tmp_path, identity, resumed.model, resumed.progress, resumed.lanes)
        assert valid_snapshots(tmp_path, identity) == [third, second]
        assert not first.exists()
        resumed.advance(params)
        assert resumed.model.exploration_rate == pytest.approx(0.05)
    with pytest.raises(ValueError, match="compatible"):
        latest(tmp_path, identity.model_copy(update={"source": "different"}))
    (third / "training.pt").unlink()
    assert latest(tmp_path, identity)[0] == second
    (second / "training.pt").write_bytes(b"partial")
    with pytest.raises(ValueError, match="complete"):
        latest(tmp_path, identity)


def test_full_replay_nonzero_position_and_python_rng(tmp_path: Path) -> None:
    params = miniature()
    identity = Identity(
        name="wrap",
        mode="campaign",
        run_id="test",
        params=params,
        packages={},
        source="test",
        git={},
    )
    order = params.plan.shuffled(42)
    with learner(Scheduler(order, 100000, Progress()), params) as session:
        for _ in range(3):
            session.advance(params)
        buf = replay(session.model)
        assert (buf.full, buf.pos, buf.size(), buf.buffer_size * buf.n_envs) == (
            True,
            1,
            2,
            6,
        )
        save(tmp_path, identity, session.model, session.progress, session.lanes)
        session.advance(params)
        expected = evidence(session.model)
    path, saved = latest(tmp_path, identity)
    with learner(Scheduler(order, 100000, saved.progress), params) as resumed:
        restore(path, saved, resumed.model, resumed.lanes)
        buf = replay(resumed.model)
        assert (buf.full, buf.pos, buf.size(), buf.buffer_size * buf.n_envs) == (
            True,
            1,
            2,
            6,
        )
        random.getrandbits(32)
        assert order == params.plan.shuffled(42)
        resumed.advance(params)
        assert buf.full and buf.pos == 0
        assert evidence(resumed.model) == expected
        assert resumed.progress.episodes == session.progress.episodes


def test_periodic_selection_and_capped_final_state(tmp_path: Path) -> None:
    data = miniature().model_dump()
    data["plan"].update(phases=((1, 1, 1),) * 6, max_episodes=18, max_transitions=15)
    data["tracking"].update(validation_every=6, generations=(0, 6, 18))
    params = Parameters.model_validate(data)
    order = params.plan.shuffled(42)
    with learner(Scheduler(order, 100000, Progress()), params) as session:
        progress, model = session.progress, session.model
        session.advance(params)
        session.advance(params)
        evaluate_due(tmp_path, model, params, "campaign", 3, progress)
        assert len(progress.evaluations) == 1
        assert progress.evaluations[0]["regular"] == [6]
        assert progress.evaluations[0]["generations"] == [6]
        assert sum(progress.evaluations[0]["reasons"].values()) == 90
        assert progress.evaluations[0]["per_level"] == 30
        session.advance(params)
        session.advance(params)
        evaluate_due(tmp_path, model, params, "campaign", 9, progress)
        mid = progress.evaluations[-1]
        assert mid["regular"] == [12] and not mid["generations"]
        session.advance(params)
        py, cpu = random.getstate(), torch.get_rng_state()
        rng = np.random.get_state(legacy=True)
        action_rng = session.lanes[0].action_space.np_random.bit_generator.state
        before = evidence(model)
        counts = counters(model, progress, params)
        assert model.num_timesteps == params.plan.max_transitions
        evaluate_due(tmp_path, model, params, "campaign", 12, progress, final=True)
        assert random.getstate() == py and torch.equal(cpu, torch.get_rng_state())
        assert session.lanes[0].action_space.np_random.bit_generator.state == action_rng
        after = np.random.get_state(legacy=True)
        assert rng[0] == after[0] and rng[2:] == after[2:]
        np.testing.assert_array_equal(rng[1], after[1])
        assert evidence(model) == before and counts == counters(model, progress, params)
        assert len(progress.catalogue) == 1 and len(progress.evaluations) == 3
        assert not progress.evaluations[-1]["generations"]
        mid["mean"] = 2.0
        selection = select_models(tmp_path, progress.evaluations)
        assert selection["best"]["milestone"] == 12
        assert digest(tmp_path / "best.pt") == mid["sha256"]
        assert digest(tmp_path / "last.pt") == progress.evaluations[-1]["sha256"]
