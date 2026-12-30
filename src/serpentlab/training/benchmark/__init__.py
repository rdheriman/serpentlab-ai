"""Benchmark protocol shared by the lightweight launcher and isolated workers."""

import math
from dataclasses import dataclass
from typing import Any

type Record = dict[str, Any]
WINDOWS = (("warmup", 4_096), ("A", 16_384), ("B", 16_384))
TARGET_INTERVAL = 1_024
THREAD_VARS = (
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
    "BLIS_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
)


@dataclass(frozen=True)
class Trial:
    device: str
    envs: int
    seed: int = 42
    batch: int = 64


def require_device(requested: str, actual: str) -> None:
    if requested != actual.split(":")[0]:
        raise RuntimeError(f"Requested {requested}, model is on {actual}")


def check_window(name: str, transitions: int, updates: int, epsilon: float) -> None:
    expected = {
        "warmup": (4096, 768, 1 - 0.95 * 4096 / 300_000),
        "A": (20_480, 4864, 1 - 0.95 * 20_480 / 300_000),
        "B": (36_864, 8960, 0.05),
    }
    steps, gradients, rate = expected[name]
    if (transitions, updates) != (steps, gradients) or not math.isclose(epsilon, rate):
        raise AssertionError(
            f"{name}: unexpected {transitions=}, {updates=}, {epsilon=}"
        )


def throughput(transitions: int, seconds: float) -> float:
    if transitions <= 0 or seconds <= 0 or not math.isfinite(seconds):
        raise ValueError("A measurement requires positive counts and finite duration")
    return transitions / seconds
