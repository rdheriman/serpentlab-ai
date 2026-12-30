"""Dedicated local MLflow experiment for the frozen evaluation."""

from typing import Protocol, cast

from serpentlab.training.campaign.tracking import Tracking, flatten

from .files import BEST, LAST, PUBLIC, RUN, check, read, save, sha


class _Artifacts(Protocol):
    def log_artifact(self, run_id: str, local_path: str) -> None: ...


def track() -> None:
    from time import time

    from mlflow.entities import Metric, Param

    manifest = read(RUN / "manifest.json")
    receipt = read(RUN / "receipt.json")
    check(
        receipt["protocol"] == sha(RUN / "manifest.json")
        and receipt["summary"] == sha(PUBLIC / "final.json"),
        "Receipt mismatch",
    )
    local = Tracking()
    client = local.client
    experiment = client.get_experiment_by_name("SerpentLab-M03")
    location = (local.root / "artifacts" / "m03").as_uri()
    if experiment is None:
        exp_id = client.create_experiment("SerpentLab-M03", artifact_location=location)
    else:
        check(experiment.artifact_location.rstrip("/") == location, "Nonlocal MLflow")
        exp_id = experiment.experiment_id
    info = RUN / "mlflow.json"
    if info.exists():
        rid = read(info)["run_id"]
    else:
        rid = client.create_run(
            exp_id,
            run_name="m03-v1",
            tags={
                "campaign": manifest["campaign"],
                "protocol_sha256": receipt["protocol"],
            },
        ).info.run_id
        save(
            info, {"run_id": rid, "experiment": exp_id, "protocol": receipt["protocol"]}
        )
    run = client.get_run(rid)
    check(
        run.info.experiment_id == exp_id
        and (run.info.artifact_uri or "").startswith(location + "/")
        and run.data.tags["protocol_sha256"] == receipt["protocol"],
        "MLflow identity",
    )
    args = {
        "training_run_id": manifest["training_run_id"],
        "primary": BEST,
        "last": LAST,
        "rules_version": manifest["rules_version"],
        "protocol": receipt["protocol"],
        "count": str(receipt["count"]),
        "provider": "CPUExecutionProvider",
        **manifest["packages"],
    }
    summary = read(PUBLIC / "final.json")
    values = flatten(summary["agents"], "test.")
    for label, v in summary["paired_best_minus_last"].items():
        values["paired." + label] = v["mean_difference"]
    for label, v in read(RUN / "diagnosis.json").items():
        values["validation." + label + ".total"] = v["total"]
    if run.info.status != "FINISHED":
        now = int(time() * 1000)
        client.log_batch(
            rid,
            params=[Param(k, v) for k, v in args.items() if k not in run.data.params],
            metrics=[
                Metric(k, v, now, 0)
                for k, v in values.items()
                if k not in run.data.metrics
            ],
            synchronous=True,
        )
        uploader = cast(_Artifacts, client)
        for file in (
            RUN / "manifest.json",
            RUN / "receipt.json",
            RUN / "parity.json",
            RUN / "diagnosis.json",
            RUN / "geometry.json",
            PUBLIC / "catalogue.json",
            PUBLIC / "validation.json",
            PUBLIC / "final.json",
        ):
            uploader.log_artifact(rid, str(file))
        client.set_terminated(rid)
    run = client.get_run(rid)
    check(
        run.info.status == "FINISHED"
        and run.data.params == args
        and run.data.metrics == values,
        "MLflow verification",
    )
    print(rid, run.info.status, len(values), "metrics")
