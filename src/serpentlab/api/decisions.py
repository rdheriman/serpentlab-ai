"""CPU production kernel. The actor belongs to one caller, never to Assets."""

import json
from collections.abc import Callable
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from threading import Lock
from typing import Literal

from serpentlab.deadline.dynamic import Dynamic, Settings
from serpentlab.evaluation.planning.geometry import View
from serpentlab.evaluation.planning.policy import Agent, Decision, Values
from serpentlab.inference.runtime import Observation, Policy, action
from serpentlab.survival.policy import Hybrid
from serpentlab.v2.features import observe

SIGNATURE = "60c7fa904e44b47f0176e61b6bfd25b18feb27d7416aa47faf5fe17e1494dc93"
RULES = "serpentlab-m01-m02a-v1"
type Profile = Literal[
    "G11000",
    "T4-42-250016-A0",
    "T4-42-250016-Q07",
    "T5-42-125024-A0",
    "T5-43-125024-D0",
    "A6",
]
MODELS: dict[Profile, str | None] = {
    "G11000": "best-11000",
    "T4-42-250016-A0": "T4-42-250016",
    "T4-42-250016-Q07": "T4-42-250016",
    "T5-42-125024-A0": "T5-42-125024",
    "T5-43-125024-D0": "T5-43-125024",
    "A6": None,
}


def width(name: Profile) -> int:
    return 57 if name == "G11000" else 72


class Assets:
    def __init__(
        self, root: Path, public: Path, legacy: Callable[[str], Policy] | None = None
    ):
        self.root = root
        self.public = public
        self.legacy = legacy
        self._cache: dict[str, Policy] = {}
        self._lock = Lock()

    def digest(self, name: Profile) -> str | None:
        key = MODELS[name]
        if key is None:
            return None
        content = (self.root / "catalogue.json").read_bytes()
        if sha256(content).hexdigest() != SIGNATURE:
            raise ValueError("Invalid manifest")
        return str(json.loads(content)["models"][key]["sha256"])

    def policy(self, name: Profile) -> Policy | None:
        key = MODELS[name]
        if key is None:
            return None
        root = self.public / "models" if name == "G11000" else self.root
        data = (root / f"{key}.onnx").read_bytes()
        if sha256(data).hexdigest() != self.digest(name):
            raise ValueError("Invalid weights")
        with self._lock:
            if key not in self._cache:
                self._cache[key] = (
                    self.legacy(key)
                    if name == "G11000" and self.legacy
                    else Policy(data, width=width(name))
                )
            return self._cache[key]


def create_actor(name: Profile, view: View, net: Policy | None) -> Agent:
    if (net is None) != (name == "A6"):
        raise ValueError("Wrong network")
    if name == "T4-42-250016-Q07":
        return Hybrid(view, net, "Q07")
    if name == "T5-43-125024-D0":
        return Dynamic(view, net, Settings("beam"), False)
    return Agent("A6" if net is None else "A0", view, net)


@dataclass(frozen=True, slots=True)
class Outcome:
    choice: Decision
    obs: Observation | None
    q: Values | None
    reason: str = ""
    trigger: str = ""
    invalid: bool = False
    plan: str = ""
    extra: int = 0
    retry: int = 0


def decide(actor: Agent, view: View, size: int) -> Outcome:
    if actor.net is None:
        return Outcome(actor.decide(view), None, None)
    obs = observe(view.observation_state(), actor.grid, size)
    scores = actor.net.predict(obs)[0]
    raw = action(scores)
    q: Values = (float(scores[0]), float(scores[1]), float(scores[2]))
    if actor.name == "A0":
        return Outcome(Decision(raw, raw, "raw"), obs, q)
    if not isinstance(actor, (Dynamic, Hybrid)):
        raise ValueError("Unsupported actor")
    d = actor.plan(actor.grid.node(view), q, raw)
    event = actor.event
    reason = str(event.get("reason", ""))
    pending = actor.plan_steps if isinstance(actor, Hybrid) else actor.committed
    plan = ""
    if reason in ("follow", "protected", "route"):
        plan = str(d.turn) + "".join(str(t) for _, t in pending)
    return Outcome(
        d,
        obs,
        q,
        reason,
        str(event.get("trigger", "")),
        bool(event.get("invalidated")),
        plan,
        int(event.get("expanded", 0)) if isinstance(actor, Dynamic) else 0,
        actor.retry_at if isinstance(actor, Hybrid) else 0,
    )
