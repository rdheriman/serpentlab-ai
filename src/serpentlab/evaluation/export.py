"""Write immutable ONNX models and PyTorch reference outputs in one process."""

from io import BytesIO
from pathlib import Path

import numpy as np
import torch

from serpentlab.game import Difficulty, Game
from serpentlab.inference.export import Online, graph
from serpentlab.training.observation import Observation, encode

from .audit import audit
from .files import (
    BEST,
    CAMPAIGN,
    FIXTURE,
    LAST,
    LEGACY,
    PUBLIC,
    REFERENCE,
    RULES,
    RUN,
    VALIDATION,
    Record,
    check,
    model_path,
    read,
    save,
    sha,
    write,
)


def sample() -> Observation:
    observations: list[Observation] = [
        np.asarray(c["obs"], dtype=np.float32) for c in read(FIXTURE)
    ]
    check(len(observations) == 33, "Historical sample count")
    for difficulty in Difficulty:
        for seed in VALIDATION:
            game = Game(difficulty, seed)
            for i in range(8):
                observations.append(encode(game.state))
                if game.step((seed + i) % 3).done:
                    break
    return np.stack(observations)


def describe(path: Path) -> Record:
    return {
        "path": path.relative_to(PUBLIC).as_posix(),
        "sha256": sha(path),
        "bytes": path.stat().st_size,
    }


def export(reference: Path) -> None:
    check(sha(reference) == REFERENCE, "Unrecognized historical model")
    torch.set_num_threads(1)
    rows = audit()
    observations = sample()
    models: dict[str, Record] = {}
    expected = {"observations": observations}
    for row in rows:
        m = row["milestone"]
        name = BEST if m == 11000 else f"g{m}"
        path = CAMPAIGN / row["file"]
        if name in (BEST, LAST):
            path = CAMPAIGN / ("best.pt" if name == BEST else "last.pt")
        net = Online.load(path)
        for inspect in (False, True):
            write(model_path(name, inspect), graph(net, inspect=inspect))
        models[name] = {
            "model_id": name,
            "milestone": m,
            "episodes": row["episodes"],
            "transitions": row["transitions"],
            "source_sha256": sha(path),
            "standard": describe(model_path(name)),
            "inspection": describe(model_path(name, True)),
            "q_output": "q_values",
        }
        arrays = [net.outputs(obs) for obs in observations]
        for index, group in enumerate(zip(*arrays, strict=True)):
            expected[f"{name}_{index}"] = np.stack(group)
    data = BytesIO()
    np.savez(data, allow_pickle=False, **expected)
    write(RUN / "pytorch.npz", data.getvalue())
    write(model_path(LEGACY), reference.read_bytes())
    models[LEGACY] = {
        "model_id": LEGACY,
        "milestone": None,
        "episodes": None,
        "transitions": 24000,
        "standard": describe(model_path(LEGACY)),
        "inspection": None,
        "q_output": "valeurs",
        "source_sha256": REFERENCE,
    }
    save(
        PUBLIC / "catalogue.json",
        {
            "schema_version": 1,
            "rules_version": RULES,
            "observation_version": "m02a-57-v1",
            "input": {"name": "obs", "dtype": "float32", "shape": [1, 57]},
            "q_shape": [1, 3],
            "inspection_outputs": {"relu_1": [1, 128], "relu_2": [1, 128]},
            "actions": ["straight", "left", "right"],
            "policy": "first_argmax",
            "models": models,
            "aliases": {"best": BEST, "last": LAST, "historical": LEGACY},
            "data": {
                "training": "training.json",
                "validation": "validation.json",
                "final": "final.json",
                "examples": "examples.json",
                "prediction": "prediction.json",
            },
        },
    )
    save(
        RUN / "export.json",
        {
            "torch_reference": sha(RUN / "pytorch.npz"),
            "catalogue": sha(PUBLIC / "catalogue.json"),
            "sample_size": len(observations),
        },
    )
    print(f"{len(rows)} networks exported with {len(observations)} inputs each")
