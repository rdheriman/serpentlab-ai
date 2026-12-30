"""V1 inputs, output locations and immutable JSON records."""

import hashlib
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any

from serpentlab.game import Difficulty

type Record = dict[str, Any]

CAMPAIGN = Path("runs/campaigns/m02d-01")
RUN = Path("runs/m03/v1")
PUBLIC = Path("artifacts/m03/v1")
FIXTURE = Path("tests/fixtures/cas_reference.json")
REFERENCE = "eb18f52e64be257df4e4614f020a2c09174906cdf5b62cd240fa4e06af6f7c21"
BEST = "best-11000"
LAST = "g12000"
LEGACY = "historical-24000"
RANDOM = "uniform"
AGENTS = (BEST, LAST, LEGACY, RANDOM)
VALIDATION = range(20000, 20030)
TEST = range(30000, 30100)
RULES = "serpentlab-m01-m02a-v1"
LEVELS = tuple(d.value for d in Difficulty)
LIMIT = 1500


def check(ok: object, message: str) -> None:
    if not ok:
        raise ValueError(message)


def sha(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def read(path: Path) -> Any:
    return json.loads(path.read_bytes())


def write(path: Path, body: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        check(path.read_bytes() == body, f"Refusing to replace {path}")
        return
    with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        stream.write(body)
    temp = Path(stream.name)
    try:
        if PUBLIC in path.parents:
            temp.chmod(0o644)
        os.link(temp, path)
    finally:
        temp.unlink()


def save(path: Path, data: object) -> None:
    write(
        path,
        (json.dumps(data, allow_nan=False, sort_keys=True, indent=2) + "\n").encode(),
    )


def hashes(folder: Path) -> dict[str, str]:
    return {
        p.relative_to(folder).as_posix(): sha(p)
        for p in sorted(folder.rglob("*"))
        if p.is_file()
    }


def model_path(model_id: str, inspection: bool = False) -> Path:
    suffix = ".inspect" if inspection else ""
    return PUBLIC / "models" / f"{model_id}{suffix}.onnx"
