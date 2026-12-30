"""Advance one complete SB3 collection and optimization block at a time."""

import hashlib
import json
import math
import resource
from collections.abc import Generator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from itertools import accumulate
from pathlib import Path
from time import monotonic

import torch
from stable_baselines3.common.logger import Logger
from stable_baselines3.common.vec_env import DummyVecEnv

from serpentlab.game import Difficulty

from ..benchmark.monitor import sample
from ..dqn import TransitionDQN, learn_transitions, make_dqn
from ..smoke import check_weights, copy_weights
from .checkpoint import counters, evidence, replay, restore, save
from .config import Parameters, ProfileName
from .progression import (
    Progress,
    Record,
    Scheduler,
    TrainingEnv,
    crossed,
    statistics,
    stop_reasons,
)
from .storage import Identity, latest, write_json
from .tracking import Tracking
from .validation import best, evaluate_due, select_models


def prepared(params: Parameters) -> Record:
    order = params.plan.shuffled(params.dqn.seed)
    return {
        "parameters": params.model_dump(mode="json"),
        "order": order,
        "quotas": dict(zip(Difficulty, params.plan.totals, strict=True)),
    }


def load_order(params: Parameters, path: Path | None) -> list[Difficulty]:
    if path is None:
        return params.plan.shuffled(params.dqn.seed)
    plan = json.loads(path.read_bytes())
    if plan != prepared(params):
        raise ValueError("Stale or corrupt prepared plan")
    return [Difficulty(d) for d in plan["order"]]


@dataclass
class Stop:
    requested: bool = False

    def request(self, signum: int, frame: object) -> None:
        self.requested = True


@dataclass
class Session:
    model: TransitionDQN
    lanes: list[TrainingEnv]
    progress: Progress

    def advance(self, params: Parameters) -> None:
        learn_transitions(self.model, params.profile.envs)
        if self.model.updates:
            loss = float(self.model.logger.name_to_value["train/loss"])
            if not math.isfinite(loss):
                raise ArithmeticError("Non-finite loss")
            self.progress.last_loss = loss

    def record(self, params: Parameters, thresholds: list[int]) -> None:
        progress, model = self.progress, self.model
        if not all(torch.isfinite(p).all() for p in model.policy.parameters()):
            raise ArithmeticError("Non-finite model parameters")
        memory = sample(monotonic(), False)
        progress.history.append(
            {
                **counters(model, progress, params),
                "thresholds": thresholds,
                "levels": statistics(progress.episodes),
                "loss": progress.last_loss,
                "seconds": progress.training_seconds,
                "transitions_per_second": model.num_timesteps
                / progress.training_seconds,
                "peak_rss_mib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
                / 1024,
                "available_mib": memory.available,
                "swap_used_mib": memory.swap_used,
            }
        )

    def report(self, identity: Identity, reasons: list[str]) -> Record:
        progress = self.progress
        cases = {
            "finished": [e.model_dump(mode="json") for e in progress.episodes],
            "active": [env.active.model_dump(mode="json") for env in self.lanes],
        }
        return {
            "mode": identity.mode,
            "stop": reasons,
            **counters(self.model, progress, identity.params),
            "planned": dict(zip(Difficulty, identity.params.plan.totals, strict=True)),
            "observed": statistics(progress.episodes),
            "active": [
                lane.active.scenario.model_dump(mode="json") for lane in self.lanes
            ],
            "interrupted": 0,
            "loss": progress.last_loss,
            "evidence": evidence(self.model),
            "episodes_sha256": hashlib.sha256(
                json.dumps(cases, sort_keys=True).encode()
            ).hexdigest(),
            "generations": progress.catalogue,
            "best": best(progress.evaluations)["milestone"],
        }


@contextmanager
def learner(schedule: Scheduler, params: Parameters) -> Generator[Session]:
    p = params.profile
    torch.set_num_threads(p.threads)
    lanes: list[TrainingEnv] = []

    def create() -> TrainingEnv:
        lane = TrainingEnv(schedule, p)
        lanes.append(lane)
        return lane

    with closing(DummyVecEnv([create for _ in range(p.envs)])) as vec:
        model = make_dqn(vec, params.network())
        model.set_logger(Logger(folder=None, output_formats=[]))
        yield Session(model, lanes, schedule.progress)


def write_results(root: Path, progress: Progress, summary: Record) -> list[Path]:
    paths: list[Path] = []
    for name, data in (
        ("history", progress.history),
        ("catalogue", progress.catalogue),
        ("evaluations", progress.evaluations),
        ("summary", summary),
    ):
        path = root / (name + ".json")
        write_json(path, data)
        paths.append(path)
    write_json(
        root / "episodes.json", [e.model_dump(mode="json") for e in progress.episodes]
    )
    return paths


def limits(params: Parameters, mode: ProfileName, model: TransitionDQN) -> list[str]:
    goal = params.pilot.max_episodes if mode == "pilot" else params.plan.max_episodes
    return stop_reasons(
        model.episodes, model.num_timesteps, goal, params.plan.max_transitions
    )


def run(
    root: Path,
    identity: Identity,
    tracking: Tracking,
    order: list[Difficulty],
    stop: Stop,
    *,
    resume: bool,
    pause: bool,
    probe: bool = False,
) -> Record:
    params, mode = identity.params, identity.mode
    checkpoint = latest(root, identity) if resume else None
    progress = checkpoint[1].progress if checkpoint else Progress()
    schedule = Scheduler(order, params.plan.first_seed, progress)
    with learner(schedule, params) as session:
        model = session.model
        if checkpoint:
            restore(*checkpoint, model, session.lanes)
            print(
                json.dumps(
                    {
                        "restored": counters(model, progress, params),
                        "evidence": evidence(model),
                    }
                ),
                flush=True,
            )
        started = monotonic()
        elapsed = progress.training_seconds
        initial = copy_weights(model)
        initial_updates = model.updates
        if probe:
            if not initial_updates or not resume or mode != "pilot":
                raise ValueError("Probe requires a pilot checkpoint with gradients")
            session.advance(params)
            return {
                "probe": counters(model, progress, params),
                "evidence": evidence(model),
                "change": check_weights(model, initial),
            }
        if not checkpoint:
            evaluate_due(root, model, params, mode, -1, progress)
        tracking.log(identity, progress)
        reasons = limits(params, mode, model)
        boundaries = tuple(accumulate(map(sum, params.plan.phases)))
        buf = replay(model)
        capacity = buf.buffer_size * params.profile.envs
        while not reasons:
            previous = model.episodes
            assigned = progress.assigned
            session.advance(params)
            current = model.episodes
            if mode == "campaign" and (
                assigned == 0
                or any(assigned <= n < progress.assigned for n in boundaries)
                or model.num_timesteps in (capacity, capacity + params.profile.envs)
            ):
                print(
                    json.dumps(
                        {
                            "progress": counters(model, progress, params),
                            "buffer_position": buf.pos,
                            "full": buf.full,
                        }
                    ),
                    flush=True,
                )
            reasons = limits(params, mode, model)
            if not reasons and (
                stop.requested or (pause and current >= params.pilot.pause_after)
            ):
                reasons = ["pause"]
            settings = params.tracking
            metrics = crossed(previous, current, settings.metrics_every)
            saving = crossed(previous, current, settings.checkpoint_every)
            evaluations = len(progress.evaluations)
            evaluate_due(
                root,
                model,
                params,
                mode,
                previous,
                progress,
                final=mode == "campaign" and bool(reasons) and reasons != ["pause"],
            )
            if metrics or reasons or saving:
                progress.training_seconds = elapsed + monotonic() - started
            if metrics or reasons:
                session.record(params, metrics)
                tracking.preserve_measurement(progress.history[-1])
            if saving or reasons:
                if model.updates > initial_updates:
                    check_weights(model, initial)
                save(root, identity, model, progress, session.lanes)
            if metrics or reasons or evaluations != len(progress.evaluations):
                tracking.log(identity, progress)
                write_json(root / "history.json", progress.history)
                write_json(root / "catalogue.json", progress.catalogue)
                write_json(root / "evaluations.json", progress.evaluations)
        summary = session.report(identity, reasons)
        if mode == "campaign" and reasons != ["pause"]:
            summary["selection"] = select_models(root, progress.evaluations)
        files = write_results(root, progress, summary)
        tracking.finish(identity, files, complete=reasons != ["pause"])
        return summary
