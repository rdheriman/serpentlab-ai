"""Linux host metrics, sampled by the launcher outside the learning process."""

import os
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path
from time import monotonic

from . import Record


@dataclass(frozen=True)
class Sample:
    second: float
    available: float
    swap_used: float
    swap_in: int
    swap_out: int
    full_stall_us: int
    vram_used: int | None


def nvidia_used() -> int | None:
    try:
        return int(
            subprocess.check_output(
                [
                    "nvidia-smi",
                    "-i",
                    "0",
                    "--query-gpu=memory.used",
                    "--format=csv,noheader,nounits",
                ],
                stderr=subprocess.DEVNULL,
                timeout=2,
            ).strip()
        )
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def sample(start: float, gpu: bool) -> Sample:
    mem = {
        k: int(v.split()[0])
        for k, v in (
            line.split(":") for line in Path("/proc/meminfo").read_text().splitlines()
        )
    }
    pages = {
        k: int(v)
        for k, v in (
            line.split()
            for line in Path("/proc/vmstat").read_text().splitlines()
            if line.startswith("pswp")
        )
    }
    psi = Path("/proc/pressure/memory")
    full = int(psi.read_text().split("total=")[-1]) if psi.exists() else 0
    return Sample(
        monotonic() - start,
        mem["MemAvailable"] / 1024,
        (mem["SwapTotal"] - mem["SwapFree"]) / 1024,
        pages["pswpin"],
        pages["pswpout"],
        full,
        nvidia_used() if gpu else None,
    )


def pressure(samples: list[Sample]) -> str | None:
    last = samples[-1]
    if last.available < 192:
        return "Critical MemAvailable"
    if last.vram_used is not None and last.vram_used > 4_000:
        return "Critical GPU headroom"
    # Require both sustained paging and time lost to memory pressure (Linux PSI).
    if len(samples) >= 4:
        recent = samples[-4:]
        for prev, cur in zip(recent, recent[1:], strict=False):
            elapsed = cur.second - prev.second
            pages = cur.swap_in + cur.swap_out - prev.swap_in - prev.swap_out
            if (
                pages * os.sysconf("SC_PAGE_SIZE") < 4 * 2**20 * elapsed
                or cur.full_stall_us - prev.full_stall_us < 150_000 * elapsed
            ):
                break
        else:
            return "Sustained swap I/O and memory stalls"
    return None


def summarize(samples: list[Sample]) -> Record:
    first, last = samples[0], samples[-1]
    page_mib = os.sysconf("SC_PAGE_SIZE") / 2**20
    return {
        "min_available_mib": min(s.available for s in samples),
        "swap_delta_mib": last.swap_used - first.swap_used,
        "swap_in_mib": (last.swap_in - first.swap_in) * page_mib,
        "swap_out_mib": (last.swap_out - first.swap_out) * page_mib,
        "vram_peak_mib": max(
            (s.vram_used for s in samples if s.vram_used is not None), default=None
        ),
        "samples": [asdict(s) for s in samples],
    }
