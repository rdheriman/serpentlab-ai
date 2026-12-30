"""Launch sequential trials in isolated interpreters without importing torch."""

import argparse
import json
import os
import signal
import subprocess
import tempfile
from collections.abc import Iterator
from dataclasses import asdict
from pathlib import Path
from time import monotonic

from . import THREAD_VARS, Record, Trial
from .monitor import pressure, sample, summarize


def run_trial(trial: Trial) -> Record:
    cuda = trial.device == "cuda"
    python = Path(".venv-cuda" if cuda else ".venv") / "bin/python"
    if not python.exists():
        return {"status": "unavailable", "error": f"Missing {python}"}
    start = monotonic()
    samples = [sample(start, cuda)]
    if reason := pressure(samples):
        return {"status": "memory", "error": reason, "memory": summarize(samples)}
    command = [
        str(python),
        "-m",
        "serpentlab.training.benchmark.worker",
        json.dumps(asdict(trial)),
    ]
    env = {**os.environ, **dict.fromkeys(THREAD_VARS, "1")}
    with (
        tempfile.TemporaryFile(mode="w+") as output,
        subprocess.Popen(command, stdout=output, env=env) as process,
    ):
        try:
            while process.poll() is None:
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    samples.append(sample(start, cuda and len(samples) % 2 == 1))
                    if reason := pressure(samples):
                        process.send_signal(signal.SIGINT)
                        break
        finally:
            if process.poll() is None:
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.terminate()
                    process.wait()
        samples.append(sample(start, False))
        output.seek(0)
        if reason:
            result: Record = {"status": "memory", "error": reason}
        elif process.returncode:
            result = {
                "status": "memory" if process.returncode == -9 else "failed",
                "error": f"Exit code {process.returncode}",
            }
        else:
            result = json.load(output)
    return {**result, "memory": summarize(samples)}


def best(rows: list[Record], device: str) -> int | None:
    candidates = [
        r
        for r in rows
        if r["device"] == device
        and r["status"] == "ok"
        and r["batch"] == 64
        and r["seed"] == 42
    ]
    if not candidates:
        return None
    fastest = max(candidates, key=lambda r: r["windows"]["B"]["transitions_s"])
    return int(fastest["envs"])


def blocked_by_memory(rows: list[Record], trial: Trial) -> bool:
    for row in rows:
        if row["status"] != "memory":
            continue
        # A CUDA process also needs host RAM. Conversely, a GPU allocation
        # failure alone need not prevent testing a smaller CPU process.
        if row["device"] == "cpu" and trial.device == "cuda":
            return True
        if (
            row["device"] == trial.device
            and row["envs"] <= trial.envs
            and row["batch"] <= trial.batch
        ):
            return True
    return False


def series(rows: list[Record], extra_batches: bool) -> Iterator[Trial]:
    for device, counts in (("cpu", (1, 4, 8)), ("cuda", (1, 4, 8, 16, 32))):
        for n in counts:
            yield Trial(device, n)
            if rows[-1]["status"] != "ok":
                break
    winner = best(rows, "cuda")
    if winner and winner > 8:
        yield Trial("cpu", winner)
    finalists = {"cpu": best(rows, "cpu"), "cuda": winner}
    for seed, order in ((43, ("cuda", "cpu")), (44, ("cpu", "cuda"))):
        for device in order:
            if workers := finalists[device]:
                yield Trial(device, workers, seed)
    if extra_batches and winner:
        for batch in (128, 256):
            yield Trial("cuda", winner, batch=batch)
            if rows[-1]["status"] != "ok":
                break


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--device", choices=("cpu", "cuda"))
    mode.add_argument("--series", action="store_true")
    parser.add_argument("--extra-batches", action="store_true")
    parser.add_argument("--envs", type=int, choices=(1, 4, 8, 16, 32), default=1)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--batch", type=int, default=64)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    path: Path = args.output
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch(exist_ok=False)
    rows: list[Record] = []
    trials = (
        series(rows, args.extra_batches)
        if args.series
        else iter([Trial(args.device, args.envs, args.seed, args.batch)])
    )
    for trial in trials:
        print(trial, flush=True)
        result: Record = (
            {"status": "skipped", "error": "Previous memory pressure"}
            if blocked_by_memory(rows, trial)
            else run_trial(trial)
        )
        rows.append({**asdict(trial), **result})
        with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as temp:
            json.dump(rows, temp, indent=2, allow_nan=False)
        Path(temp.name).replace(path)
        memory: Record = result.get("memory", {})
        windows: Record = result.get("windows", {})
        print(
            result["status"],
            result.get("error", ""),
            [round(windows[k]["transitions_s"], 1) for k in ("A", "B") if k in windows],
            {k: v for k, v in memory.items() if k != "samples"},
            flush=True,
        )
    if any(row["status"] != "ok" for row in rows):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
