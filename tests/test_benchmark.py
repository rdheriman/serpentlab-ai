from dataclasses import replace

import pytest

from serpentlab.training.benchmark import (
    TARGET_INTERVAL,
    WINDOWS,
    Record,
    Trial,
    check_window,
    require_device,
    throughput,
)
from serpentlab.training.benchmark.__main__ import best, blocked_by_memory, series
from serpentlab.training.benchmark.monitor import Sample, pressure, summarize
from serpentlab.training.dqn import DQNConfig, update_cadence


@pytest.mark.parametrize(
    "envs,frequency,gradients",
    [(1, 4, 1), (4, 1, 1), (8, 1, 2), (16, 1, 4), (32, 1, 8)],
)
def test_matrix_cadence(envs: int, frequency: int, gradients: int) -> None:
    config = DQNConfig()
    assert config.target_update_interval == 1_000
    assert TARGET_INTERVAL == 1_024 and TARGET_INTERVAL % envs == 0
    assert update_cadence(envs, config.transitions_per_update) == (frequency, gradients)
    collected = frequency * envs
    assert collected == 4 * gradients
    transitions = updates = 0
    for name, size in WINDOWS:
        assert size % collected == 0
        for _ in range(size // collected):
            transitions += collected
            if transitions > config.learning_starts:
                updates += gradients
        rate = 0.05 if name == "B" else 1 - 0.95 * transitions / 300_000
        check_window(name, transitions, updates, rate)
    assert (transitions, updates) == (36_864, 8_960)


@pytest.mark.parametrize(
    "count,updates,rate",
    [(16_384, 8960, 0.05), (36_864, 8959, 0.05), (36_864, 8960, 0.88)],
)
def test_inconsistent_boundary(count: int, updates: int, rate: float) -> None:
    with pytest.raises(AssertionError):
        check_window("B", count, updates, rate)


def test_real_device_and_rate() -> None:
    require_device("cuda", "cuda:0")
    require_device("cpu", "cpu")
    with pytest.raises(RuntimeError):
        require_device("cuda", "cpu")
    assert throughput(16_384, 8) == 2_048
    for duration in (0, -1, float("nan"), float("inf")):
        with pytest.raises(ValueError):
            throughput(16_384, duration)


def test_swap_occupancy_and_sustained_pressure() -> None:
    start = Sample(0, 920, 5000, 100, 500, 0, None)
    samples = [replace(start, second=i, swap_out=500 + 4096 * i) for i in range(4)]
    assert pressure(samples) is None
    stalled = [replace(s, full_stall_us=i * 200_000) for i, s in enumerate(samples)]
    assert pressure(stalled[:3]) is None
    assert pressure(stalled) is not None
    assert pressure([replace(start, available=120)]) is not None
    assert pressure([replace(start, vram_used=4030)]) is not None
    stats = summarize([start, replace(start, second=1, available=650, swap_used=4990)])
    assert stats["swap_delta_mib"] == -10 and stats["swap_in_mib"] == 0
    assert stats["min_available_mib"] == 650 and stats["vram_peak_mib"] is None


def test_memory_failure_blocks_more_demanding_trials() -> None:
    rows: list[Record] = [
        {"device": "cuda", "envs": 8, "batch": 64, "status": "memory"}
    ]
    assert blocked_by_memory(rows, Trial("cuda", 16))
    assert blocked_by_memory(rows, Trial("cuda", 8, batch=128))
    assert not blocked_by_memory(rows, Trial("cuda", 4))
    assert not blocked_by_memory(rows, Trial("cpu", 8))
    rows.append({"device": "cpu", "envs": 4, "batch": 64, "status": "memory"})
    assert blocked_by_memory(rows, Trial("cuda", 1))


def test_finalists_use_window_b_and_alternate_devices() -> None:
    rows: list[Record] = []
    for trial in series(rows, extra_batches=True):
        rows.append(
            {
                "status": "ok",
                "device": trial.device,
                "seed": trial.seed,
                "envs": trial.envs,
                "batch": trial.batch,
                "windows": {
                    "A": {"transitions_s": 100 - trial.envs},
                    "B": {"transitions_s": trial.envs},
                },
            }
        )
    assert best(rows, "cpu") == best(rows, "cuda") == 32
    assert [(r["device"], r["seed"]) for r in rows if r["seed"] != 42] == [
        ("cuda", 43),
        ("cpu", 43),
        ("cpu", 44),
        ("cuda", 44),
    ]
    assert [row["batch"] for row in rows[-2:]] == [128, 256]
