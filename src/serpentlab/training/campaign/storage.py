"""Publish complete local snapshots and reject incompatible or partial inputs."""

import hashlib
import json
import os
import platform
import re
import subprocess
from importlib.metadata import version
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from uuid import uuid4

from pydantic import BaseModel

from .config import Parameters, ProfileName
from .progression import Active, Progress, Record


def write_json(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(data, allow_nan=False, indent=2, sort_keys=True) + "\n"
    with NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as stream:
        stream.write(body)
    os.replace(stream.name, path)


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def versions() -> dict[str, str]:
    packages = ("torch", "numpy", "stable-baselines3", "gymnasium", "mlflow-skinny")
    return {"python": platform.python_version(), **{p: version(p) for p in packages}}


def source_hash() -> str:
    code = hashlib.sha256()
    for path in sorted(Path("src/serpentlab").rglob("*.py")):
        code.update(str(path).encode())
        code.update(path.read_bytes())
    return code.hexdigest()


def git_info() -> dict[str, str]:
    def read(*args: str) -> str:
        return subprocess.check_output(
            ["git", "--no-optional-locks", *args], text=True
        ).strip()

    return {
        "commit": read("rev-parse", "HEAD"),
        "dirty": str(bool(read("status", "--porcelain"))).lower(),
    }


class Identity(BaseModel):
    schema_version: int = 1
    name: str
    mode: ProfileName
    run_id: str
    params: Parameters
    packages: dict[str, str]
    source: str
    git: dict[str, str]


class Snapshot(BaseModel):
    identity: Identity
    transitions: int
    updates: int
    epsilon: float
    progress: Progress
    active: list[Active]


def local(path: Path) -> bool:
    return (
        path.resolve() == path.absolute()
        and path.stat().st_uid == os.getuid()
        and path.stat().st_mode & 0o022 == 0
    )


def directory(name: str, *, fresh: bool) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", name):
        raise ValueError("Invalid campaign name")
    path = Path("runs/campaigns") / name
    if path.absolute() != path.resolve():
        raise ValueError("Campaign paths cannot use symbolic links")
    if fresh:
        path.mkdir(mode=0o700, parents=True, exist_ok=False)
    if not local(path) or not path.is_dir():
        raise ValueError("Untrusted campaign directory")
    return path


def read_identity(
    root: Path, params: Parameters, mode: ProfileName, *, inspect_only: bool = False
) -> Identity:
    path = root / "campaign.json"
    if not local(path):
        raise ValueError("Untrusted metadata")
    identity = Identity.model_validate_json(path.read_bytes())
    if (
        identity.name != root.name
        or identity.schema_version != 1
        or identity.params != params
        or identity.mode != mode
        or identity.packages != versions()
        or (not inspect_only and identity.source != source_hash())
    ):
        raise ValueError("Incompatible campaign, parameters, source or versions")
    return identity


def valid_snapshots(root: Path, identity: Identity) -> list[Path]:
    valid: list[Path] = []
    for path in sorted((root / "checkpoints").glob("step-*"), reverse=True):
        try:
            if not path.is_dir() or not local(path):
                continue
            names = {"state.json", "training.pt"}
            if {p.name for p in path.iterdir()} != names | {"manifest.json"}:
                continue
            if not all(p.is_file() and local(p) for p in path.iterdir()):
                continue
            expected = json.loads((path / "manifest.json").read_bytes())
            if expected != {key: digest(path / key) for key in names}:
                continue
            saved = Snapshot.model_validate_json((path / "state.json").read_bytes())
            if (
                saved.identity == identity
                and path.name == f"step-{saved.transitions:012d}"
            ):
                valid.append(path)
        except (OSError, ValueError):
            continue
    return valid


def latest(root: Path, identity: Identity) -> tuple[Path, Snapshot]:
    candidates = valid_snapshots(root, identity)
    if not candidates:
        raise ValueError("No complete compatible checkpoint")
    path = candidates[0]
    return path, Snapshot.model_validate_json((path / "state.json").read_bytes())


def publish(root: Path, snapshot: Snapshot, tensors: Record) -> Path:
    import torch

    folder = root / "checkpoints"
    folder.mkdir(mode=0o700, exist_ok=True)
    if not local(folder):
        raise ValueError("Untrusted checkpoint directory")
    destination = folder / f"step-{snapshot.transitions:012d}"
    with TemporaryDirectory(dir=folder) as tmp:
        staging = Path(tmp)
        write_json(staging / "state.json", snapshot.model_dump(mode="json"))
        target = staging / "training.pt"
        torch.save(tensors, target)
        target.chmod(0o600)
        write_json(
            staging / "manifest.json", {p.name: digest(p) for p in staging.iterdir()}
        )
        # Replaying from the preceding snapshot may reach a damaged one again.
        if destination.exists():
            if destination in valid_snapshots(root, snapshot.identity):
                raise FileExistsError(destination)
            destination.rename(folder / f"incomplete-{uuid4().hex}")
        staging.rename(destination)
    valid = valid_snapshots(root, snapshot.identity)
    if destination not in valid:
        raise ValueError("Checkpoint verification failed")
    for old in valid[2:]:
        for name in ("state.json", "training.pt", "manifest.json"):
            (old / name).unlink()
        old.rmdir()
    return destination
