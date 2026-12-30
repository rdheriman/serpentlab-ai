"""One local MLflow run per campaign, keyed by global transitions."""

import json
import os
from pathlib import Path
from time import time
from typing import Protocol, cast

from .config import Parameters, ProfileName
from .progression import Progress, Record
from .storage import Identity, git_info, source_hash, versions

os.environ["MLFLOW_ENABLE_TELEMETRY"] = "false"
os.environ["MLFLOW_DISABLE_AGENT_HINT"] = "1"


def parameters(identity: Identity) -> dict[str, str]:
    result = {"mode": identity.mode, "source": identity.source, **identity.git}
    result.update({f"version.{k}": v for k, v in identity.packages.items()})
    for group, settings in identity.params.model_dump(mode="json").items():
        for key, value in settings.items():
            result[f"{group}.{key}"] = (
                value if isinstance(value, str) else json.dumps(value)
            )
    return result


def flatten(data: Record, prefix: str) -> dict[str, float]:
    result: dict[str, float] = {}
    for key, value in data.items():
        if isinstance(value, dict):
            result.update(flatten(cast(Record, value), prefix + key + "."))
        elif isinstance(value, int | float):
            result[prefix + key] = float(value)
    return result


def readings(progress: Progress) -> dict[tuple[str, int], float]:
    result: dict[tuple[str, int], float] = {}
    for prefix, rows in (
        ("train.", progress.history),
        ("validation.", progress.evaluations),
    ):
        for row in rows:
            for key, value in flatten(row, prefix).items():
                result[key, row["transitions"]] = value
    return result


class _Uploader(Protocol):
    def log_artifact(self, run_id: str, local_path: str) -> None: ...


class Tracking:
    def __init__(self) -> None:
        from mlflow.tracking import MlflowClient

        self.root = Path("runs/tracking").absolute()
        self.root.mkdir(parents=True, exist_ok=True)
        if self.root.resolve() != self.root:
            raise ValueError("Expected a local tracking directory")
        self.client = MlflowClient(tracking_uri=f"sqlite:///{self.root}/mlflow.db")
        self.logged: dict[tuple[str, int], float] = {}

    def start(self, name: str, params: Parameters, mode: ProfileName) -> Identity:
        from mlflow.entities import Param

        experiment = self.client.get_experiment_by_name("SerpentLab")
        location = (self.root / "artifacts").as_uri()
        if experiment is None:
            experiment_id = self.client.create_experiment(
                "SerpentLab", artifact_location=location
            )
        else:
            if experiment.artifact_location.rstrip("/") != location:
                raise ValueError("Expected local artifact storage")
            experiment_id = experiment.experiment_id
        run = self.client.create_run(experiment_id, run_name=name)
        identity = Identity(
            name=name,
            mode=mode,
            run_id=run.info.run_id,
            params=params,
            packages=versions(),
            source=source_hash(),
            git=git_info(),
        )
        self.client.log_batch(
            identity.run_id,
            params=[Param(k, v) for k, v in parameters(identity).items()],
            synchronous=True,
        )
        return identity

    def read(self, identity: Identity) -> Record:
        run = self.client.get_run(identity.run_id)
        if run.data.params != parameters(identity) or not (
            run.info.artifact_uri or ""
        ).startswith((self.root / "artifacts").as_uri() + "/"):
            raise ValueError("Tracking metadata mismatch")
        self.logged.clear()
        for key in run.data.metrics:
            for point in self.client.get_metric_history(identity.run_id, key):
                if (key, point.step) in self.logged:
                    raise ValueError("Duplicate metric")
                self.logged[key, point.step] = point.value
        return {
            "run_id": identity.run_id,
            "status": run.info.status,
            "artifacts": run.info.artifact_uri,
            "parameters": run.data.params,
            "metrics": run.data.metrics,
            "points": len(self.logged),
            "training_steps": sorted(
                s for k, s in self.logged if k == "train.episodes"
            ),
            "validation_steps": sorted(
                s for k, s in self.logged if k == "validation.mean"
            ),
        }

    def log(self, identity: Identity, progress: Progress) -> None:
        from mlflow.entities import Metric

        now = int(time() * 1000)
        pending: dict[tuple[str, int], float] = {}
        for key, value in readings(progress).items():
            if key not in self.logged:
                pending[key] = value
            elif self.logged[key] != value:
                raise ValueError(f"Conflicting measurement at {key}")
        if pending:
            self.client.log_batch(
                identity.run_id,
                metrics=[Metric(k, v, now, s) for (k, s), v in pending.items()],
                synchronous=True,
            )
            self.logged.update(pending)

    def preserve_measurement(self, row: Record) -> None:
        # A crash can leave SQLite ahead of the last 500-episode snapshot.
        # Preserve the first timing and memory readings when replaying that block.
        for key in (
            "seconds",
            "transitions_per_second",
            "peak_rss_mib",
            "available_mib",
            "swap_used_mib",
        ):
            row[key] = self.logged.get((f"train.{key}", row["transitions"]), row[key])

    def finish(self, identity: Identity, files: list[Path], complete: bool) -> None:
        uploader = cast(_Uploader, self.client)
        for path in files:
            uploader.log_artifact(identity.run_id, str(path))
        if complete:
            self.client.set_terminated(identity.run_id)
