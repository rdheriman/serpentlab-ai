"""Synthetic unit checks. No campaign, private weights or held-out games."""

from pathlib import Path

import numpy as np
import pytest
import torch

from serpentlab.evaluation.files import AGENTS, BEST, LEVELS, RANDOM, Record, write
from serpentlab.evaluation.parity import compare
from serpentlab.evaluation.replay import Frame, alternatives, examine, play
from serpentlab.evaluation.statistics import summarize
from serpentlab.game import Board, Difficulty, Direction, EndReason, GameState, step
from serpentlab.inference.export import Online, graph
from serpentlab.inference.runtime import Policy, action
from serpentlab.training.observation import encode


def state() -> GameState:
    return GameState(
        board=Board(),
        body=((0, 0), (1, 0), (1, 1), (0, 1)),
        obstacles=frozenset(),
        direction=Direction.WEST,
        target=(5, 5),
        food_rng=17,
    )


def test_first_maximum_and_independent_action_gate() -> None:
    q = np.array([2, 2, 1], dtype=np.float32)
    changed = q.copy()
    changed[1] += 1e-6
    result = compare(q[None, :], changed[None, :], decisions=True)
    assert action(q) == 0 and action(changed) == 1
    assert result["outside_tolerance"] == 0 and result["actions_differ"] == 1
    assert result["near_ties"] == 1
    with pytest.raises(ValueError):
        action(np.array([1, np.nan, 0], dtype=np.float32))


@pytest.mark.parametrize("inspect", [False, True])
def test_float32_graph(tmp_path: Path, inspect: bool) -> None:
    net = Online()
    with torch.no_grad():
        for p in net.q_net.parameters():
            p.fill_(0.01)
    model = tmp_path / "synthetic.onnx"
    write(model, graph(net, inspect=inspect))
    policy = Policy(model, inspect=inspect)
    obs = encode(state())
    values = policy.predict(obs)
    assert [v.shape for v in values] == ([(3,), (128,), (128,)] if inspect else [(3,)])
    for expected, observed in zip(net.outputs(obs)[: len(values)], values, strict=True):
        np.testing.assert_allclose(expected, observed, rtol=1e-5, atol=1e-5)
    with pytest.raises(ValueError):
        policy.predict(obs[:-1])
    with pytest.raises(ValueError):
        Policy(model, inspect=not inspect)


def test_counterfactual_allows_tail_without_mutation() -> None:
    s = state()
    after = step(s, 0)
    assert after.end_reason == EndReason.OUT_OF_BOUNDS
    assert alternatives(s) == [1]
    assert step(s, 1).body[0] == s.body[-1]
    result = examine([Frame(1, s, np.array([1, 0, 0], np.float32), 0, after)])
    assert result["alternatives"] == 1 and s == state()


def test_no_escape_and_unknown_branch() -> None:
    from dataclasses import replace

    s = replace(state(), body=(*state().body, (0, 2)))
    assert not alternatives(s)
    f = Frame(1, s, np.zeros(3, np.float32), 0, step(s, 0))
    result = examine([f])
    assert result["last_branch"] is None and result["alternatives"] == 0


def test_uniform_reproducible_independent_of_order() -> None:
    original = play(RANDOM, None, Difficulty.MEDIUM, 47)
    play(RANDOM, None, Difficulty.HARD, 77)
    assert play(RANDOM, None, Difficulty.MEDIUM, 47) == original
    with pytest.raises(ValueError):
        play(BEST, None, Difficulty.MEDIUM, 47)


def test_paired_bootstrap_and_missing_duplicate_cases() -> None:
    seeds = range(3, 9)
    rows: list[Record] = [
        {
            "model_id": name,
            "difficulty": level,
            "seed": s,
            "score": s + int(name == BEST),
            "moves": 10,
            "transitions": 11,
            "reason": "obstacle",
            "period": None,
        }
        for name in AGENTS
        for level in LEVELS
        for s in seeds
    ]
    a = summarize(rows, seeds)
    assert a == summarize(rows[::-1], seeds)
    for entry in a["paired_best_minus_last"].values():
        assert entry == {"mean_difference": 1, "ci95": [1, 1]}
    for broken in (rows[:-1], rows + [rows[0]], rows[:-1] + [rows[0]]):
        with pytest.raises(ValueError):
            summarize(broken, seeds)


def test_existing_evidence_is_never_overwritten(tmp_path: Path) -> None:
    path = tmp_path / "test.json"
    write(path, b"one")
    write(path, b"one")
    with pytest.raises(ValueError, match="replace"):
        write(path, b"two")
    assert path.read_bytes() == b"one"
