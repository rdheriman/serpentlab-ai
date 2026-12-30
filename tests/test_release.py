"""Exercise CI rejection on disposable copies of the public release."""

import shutil
import subprocess
import sys
from pathlib import Path

import pytest


@pytest.mark.parametrize("missing", [True, False], ids=["missing-json", "changed-onnx"])
def test_release_rejects_damage(tmp_path: Path, missing: bool) -> None:
    root = shutil.copytree("artifacts/m03/v1", tmp_path / "copy")
    if missing:
        (root / "validation.json").unlink()
        reason = "Unexpected inventory: ['validation.json']"
    else:
        model = root / "models/best-11000.onnx"
        data = model.read_bytes()
        model.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
        reason = "Fingerprint mismatch: models/best-11000.onnx"
    result = subprocess.run(
        [sys.executable, "scripts/verify_release.py", str(root)],
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert result.returncode != 0 and reason in result.stderr
