"""Validate only the public release, against the independent V1 fingerprints."""

import argparse
import json
from hashlib import sha256
from pathlib import Path

import numpy as np

from serpentlab.inference.runtime import Policy, action

REFERENCE = Path("artifacts/m03/v1.sha256")


def check(root: Path) -> None:
    files = dict(
        (name, digest)
        for digest, name in (
            line.split("  ") for line in REFERENCE.read_text().splitlines()
        )
    )
    paths = list(root.rglob("*"))
    if root.is_symlink() or any(p.is_symlink() for p in paths):
        raise ValueError("Unexpected link in release")
    actual = {p.relative_to(root).as_posix() for p in paths if p.is_file()}
    if len(files) != 25 or actual != set(files):
        raise ValueError(f"Unexpected inventory: {sorted(actual ^ set(files))}")
    for name, digest in files.items():
        if (
            name == "final.json"
            and root.resolve() == Path("runs/m05/site/m03").resolve()
        ):
            # The public player keeps only the three aggregate fields of M03.
            original = REFERENCE.with_suffix("") / name
            assert sha256(original.read_bytes()).hexdigest() == digest
            full = json.loads(original.read_bytes())
            fields = ("schema_version", "agents", "paired_best_minus_last")
            assert json.loads((root / name).read_bytes()) == {
                k: full[k] for k in fields
            }
            digest = "6b501408bacd4ca9600c05382a1eebb6fa1de49922224e17eaf7693987a35adc"
        if sha256((root / name).read_bytes()).hexdigest() != digest:
            raise ValueError(f"Fingerprint mismatch: {name}")
    payload = {
        p: json.loads((root / p).read_bytes()) for p in files if p.endswith(".json")
    }
    json.dumps(payload, allow_nan=False)
    c = payload["catalogue.json"]
    assert c["schema_version"] == 1 and c["policy"] == "first_argmax"
    assert c["rules_version"] == "serpentlab-m01-m02a-v1"
    assert c["observation_version"] == "m02a-57-v1"
    assert c["aliases"] == {
        "best": "best-11000",
        "last": "g12000",
        "historical": "historical-24000",
    }
    assert c["models"].keys() >= set(c["aliases"].values())
    assert c["input"] == {"name": "obs", "dtype": "float32", "shape": [1, 57]}
    assert c["q_shape"] == [1, 3]
    assert c["inspection_outputs"] == {"relu_1": [1, 128], "relu_2": [1, 128]}
    assert c["actions"] == ["straight", "left", "right"]
    assert set(c["data"]) == {
        "training",
        "validation",
        "final",
        "examples",
        "prediction",
    }
    assert all(v == k + ".json" for k, v in c["data"].items())
    assert set(payload) == {"catalogue.json", *c["data"].values()}
    sample = payload["prediction.json"]
    obs = np.array(sample["observation"], dtype=np.float32)
    used = set(payload)
    assert len(c["models"]) == 10
    for key, model in c["models"].items():
        assert model["model_id"] == key and key.replace("-", "").isalnum()
        assert (model["inspection"] is None) == (key == c["aliases"]["historical"])
        standard = None
        for variant, suffix in (("standard", ""), ("inspection", ".inspect")):
            asset = model[variant]
            if asset is None:
                continue
            path = f"models/{key}{suffix}.onnx"
            assert asset["path"] == path and files[path] == asset["sha256"]
            assert (root / path).stat().st_size == asset["bytes"]
            used.add(path)
            policy = Policy(root / path, inspect=bool(suffix))
            names = [model["q_output"]]
            if suffix:
                names.extend(["relu_1", "relu_2"])
            assert [n.name for n in policy.session.get_outputs()] == names
            q = policy.predict(obs)[0]
            if suffix:
                assert standard is not None
                np.testing.assert_allclose(q, standard, atol=1e-5, rtol=1e-5)
                assert action(q) == action(standard)
            else:
                standard = q
            if key == sample["model_id"]:
                assert action(q) == sample["action"]
                np.testing.assert_allclose(q, sample["q_values"], atol=1e-5, rtol=1e-5)
    assert used == actual
    print("V1 OK · 25 SHA-256 · 10 standards · 9 inspections · 6 JSON · best-11000")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run validation without Python optimization")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, nargs="?", default=REFERENCE.with_suffix(""))
    check(parser.parse_args().root)
