"""Generate independent CPU reference values for the WebAssembly check."""

import json
from pathlib import Path

import numpy as np

from serpentlab.game import Difficulty, Game
from serpentlab.inference.runtime import Policy
from serpentlab.training.observation import encode

root = Path("../artifacts/m03/v1")
cases = json.loads(Path("../tests/fixtures/cas_reference.json").read_bytes())
catalogue = json.loads((root / "catalogue.json").read_bytes())
inputs = [np.array(c["obs"], dtype=np.float32) for c in cases]
snapshots = []
for level in Difficulty:
    for seed in range(20_000, 20_030):
        game = Game(level, seed)
        for i in range(8):
            s = game.state
            snapshots.append(
                {
                    "difficulty": level.value,
                    "seed": seed,
                    "steps": i,
                    "body": s.body,
                    "direction": s.direction,
                    "target": s.target,
                    "score": s.score,
                    "since": s.since,
                    "obstacles": sorted(s.obstacles),
                    "food_rng": s.food_rng,
                }
            )
            inputs.append(encode(s))
            if game.step((seed + i) % 3).done:
                break
expected = {}
for name, model in catalogue["models"].items():
    if name == catalogue["aliases"]["historical"]:
        expected[name] = [{"q": c["q"], "action": c["action"]} for c in cases]
        continue
    standard = Policy(root / model["standard"]["path"])
    inspector = Policy(root / model["inspection"]["path"], inspect=True)
    values = []
    for obs in inputs:
        q = standard.predict(obs)[0]
        outputs = inspector.predict(obs)
        values.append(
            {
                "q": q.tolist(),
                "action": int(q.argmax()),
                "inspection": [x.tolist() for x in outputs],
            }
        )
    expected[name] = values
print(
    json.dumps(
        {
            "inputs": [x.tolist() for x in inputs],
            "expected": expected,
            "snapshots": snapshots,
        }
    )
)
