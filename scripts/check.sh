#!/usr/bin/env bash
# Run in a fresh checkout. Never train a campaign during packaging.
set -euo pipefail
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1 NUMEXPR_NUM_THREADS=1
export MLFLOW_ENABLE_TELEMETRY=false MLFLOW_DISABLE_AGENT_HINT=1 UV_NO_ENV_FILE=1
mkdir -p runs/m05
scope=${1:-all}
case "$scope" in
  all|python) uv sync --locked --group export --group api ;;
  web) uv sync --locked --no-default-groups --group inference ;;
  *) echo "Usage: bash scripts/check.sh [python|web|all]" >&2; exit 2 ;;
esac

if [[ "$scope" != web ]]; then
  .venv/bin/ruff format --check .
  .venv/bin/ruff check .
  .venv/bin/pyright
  .venv/bin/python scripts/verify_release.py
  .venv/bin/pytest -q --junitxml=runs/m05/python.xml
  .venv/bin/python -m unittest discover -s scripts -p 'test_*.py'
fi

if [[ "$scope" != python ]]; then
  npm --prefix web ci --no-audit --no-fund
  npm --prefix web run typecheck
  npm --prefix web test | tee runs/m05/node.log
  (cd web && node_modules/.bin/prettier --check src tests 'scripts/*.mjs' public/config.js index.html vite.config.mjs tsconfig.json package.json)
  npm --prefix web run build
  if [[ ${PUBLISH:-false} == true ]]; then
    .venv/bin/python scripts/release.py configure
  fi
  npm --prefix web run package
  if [[ ${PUBLISH:-false} == true ]]; then
    .venv/bin/python scripts/release.py seal
  fi
  .venv/bin/python scripts/verify_release.py runs/m05/site/m03
  tar --sort=name --mode=g-w --mtime=@0 --owner=0 --group=0 --numeric-owner -C runs/m05/site -czf runs/m05/site.tar.gz .
  sha256sum runs/m05/site.tar.gz
fi

.venv/bin/python - "$scope" <<'PY'
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

out = Path("runs/m05")
counts = []
if sys.argv[1] != "web":
    suites = ET.parse(out / "python.xml").iter("testsuite")
    n = sum(int(s.attrib["tests"]) - int(s.attrib["skipped"]) for s in suites)
    assert n >= 833
    counts.append(f"python={n}")
if sys.argv[1] != "python":
    log = (out / "node.log").read_text()
    n = int(re.search(r"(?m)^.*?pass (\d+)\s*$", log)[1])
    assert n >= 45
    counts.append(f"web={n}")
(out / "counts.txt").write_text("\n".join(counts) + "\n")
PY
