"""Local training. The default budget is always the short CPU pilot."""

import argparse
import fcntl
import json
import signal
from pathlib import Path
from time import monotonic
from uuid import uuid4

from .config import Parameters, ProfileName
from .runner import Stop, load_order, prepared, run
from .storage import directory, latest, read_identity, write_json
from .tracking import Tracking, readings

PLAN = Path("outputs/pilot/plan.json")
RESULT = Path("outputs/pilot/result.json")


def arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("prepare")
    commands.add_parser("reproduce")
    for name in ("train", "inspect", "probe"):
        command = commands.add_parser(name)
        command.add_argument("--name", required=True)
        if name != "probe":
            command.add_argument("--campaign", action="store_true")
        if name == "train":
            stops = command.add_mutually_exclusive_group()
            stops.add_argument("--pause", action="store_true")
            stops.add_argument("--resume", action="store_true")
            command.add_argument("--confirm-long-run", action="store_true")
    args = parser.parse_args()
    if args.command == "train" and (
        args.campaign != args.confirm_long_run or (args.campaign and args.pause)
    ):
        parser.error(
            "Long runs require --campaign --confirm-long-run and forbid --pause"
        )
    return args


def main() -> None:
    started = monotonic()
    args = arguments()
    params = Parameters.read()
    if args.command == "prepare":
        write_json(PLAN, prepared(params))
        return
    reproduce = args.command == "reproduce"
    name = f"dvc-{uuid4().hex}" if reproduce else args.name
    resume = args.command in ("inspect", "probe") or (
        args.command == "train" and args.resume
    )
    mode: ProfileName = "campaign" if getattr(args, "campaign", False) else "pilot"
    order = load_order(params, PLAN if reproduce else None)
    root = directory(name, fresh=not resume)
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        tracking = Tracking()
        if resume:
            identity = read_identity(
                root, params, mode, inspect_only=args.command == "inspect"
            )
            record = tracking.read(identity)
            if args.command == "inspect":
                _, saved = latest(root, identity)
                if readings(saved.progress) != tracking.logged:
                    raise ValueError("MLflow differs from the checkpoint")
                print(json.dumps(record, indent=2, sort_keys=True))
                return
        else:
            identity = tracking.start(name, params, mode)
            write_json(root / "campaign.json", identity.model_dump(mode="json"))
        stop = Stop()
        signal.signal(signal.SIGINT, stop.request)
        signal.signal(signal.SIGTERM, stop.request)
        summary = run(
            root,
            identity,
            tracking,
            order,
            stop,
            resume=resume,
            pause=getattr(args, "pause", False),
            probe=args.command == "probe",
        )
        if reproduce:
            if summary["stop"] == ["pause"]:
                raise InterruptedError("Pilot incomplete")
            write_json(RESULT, summary)
        concise = {
            k: v for k, v in summary.items() if k not in ("active", "generations")
        }
        print(
            json.dumps(
                {
                    "root": str(root),
                    "run_id": identity.run_id,
                    **concise,
                    "session_seconds": monotonic() - started,
                },
                sort_keys=True,
            )
        )


if __name__ == "__main__":
    main()
