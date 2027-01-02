"""Test the loaded Docker image on loopback and compare it to the packaged site."""

import argparse
import json
import math
import os
import statistics
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener

from gate_v2 import qualify
from public_api import Service

ROOT = Path("artifacts/m03/v1")
OUT = Path("runs/m05")
ORIGINS = [
    f"http://{host}:{port}"
    for host in ("localhost", "127.0.0.1")
    for port in (4173, 5173)
]
HTTP = build_opener(ProxyHandler({}))
LIMIT = 512 * 1024 * 1024
HOT = 10


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=90).strip()


def request(base, path, body=None, *, expected=200, origin=None, preflight=False):
    headers = {}
    if origin:
        headers["Origin"] = origin
    if preflight:
        headers["Access-Control-Request-Method"] = "POST"
        headers["Access-Control-Request-Headers"] = "content-type"
    data = None
    if body is not None:
        data = json.dumps(body, allow_nan=False).encode()
        headers["Content-Type"] = "application/json"
    req = Request(base + path, data, headers, method="OPTIONS" if preflight else None)
    start = time.perf_counter()
    try:
        response = HTTP.open(req, timeout=10)
    except HTTPError as exc:
        response = exc
    with response:
        raw = response.read()
        elapsed = (time.perf_counter() - start) * 1000
        assert response.status == expected, (path, response.status, raw[:160])
        if origin:
            allowed = origin if origin in ORIGINS else None
            assert response.headers.get("Access-Control-Allow-Origin") == allowed
            if preflight and allowed:
                assert "POST" in response.headers["Access-Control-Allow-Methods"]
                assert (
                    "content-type"
                    in response.headers["Access-Control-Allow-Headers"].lower()
                )
        if response.headers.get_content_type() == "application/json":
            return json.loads(raw), elapsed
        return raw, elapsed


@contextmanager
def serve(image, port, *, broken=False):
    start = time.perf_counter()
    cid = docker(
        "run",
        "-d",
        "--pull=never",
        "--read-only",
        "-e",
        "RENDER_GIT_COMMIT=" + os.environ.get("GITHUB_SHA", "a" * 40),
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--cpus=0.1",
        "--memory=512m",
        "--memory-swap=512m",
        "-p",
        f"127.0.0.1::{port}",
        *(["-e", f"PORT={port}"] if port != 8000 else []),
        *(["--tmpfs", "/app/artifacts/m03/v1/models:ro"] if broken else []),
        image,
    )
    try:
        info = json.loads(docker("inspect", cid))[0]
        assert info["Image"] == image
        conf = info["HostConfig"]
        assert conf["NanoCpus"] == 100_000_000
        assert conf["Memory"] == conf["MemorySwap"] == LIMIT
        bindings = info["NetworkSettings"]["Ports"][f"{port}/tcp"]
        assert len(bindings) == 1 and bindings[0]["HostIp"] == "127.0.0.1"
        base = "http://127.0.0.1:" + bindings[0]["HostPort"]
        while True:
            try:
                assert request(base, "/health")[0]["status"] == "ok"
                break
            except (URLError, ConnectionError, TimeoutError):
                if time.perf_counter() - start > 60:
                    raise
                time.sleep(0.1)
        startup = (time.perf_counter() - start) * 1000
        print(f"{cid[:12]} {base} -> {port}, santé en {startup:.1f} ms", flush=True)
        yield cid, base, startup
        state = json.loads(docker("inspect", cid))[0]["State"]
        assert state["Running"] and not state["OOMKilled"]
    except BaseException:
        subprocess.run(["docker", "logs", "--tail", "20", cid], check=False)
        raise
    finally:
        docker("rm", "-f", cid)


def usage(cid):
    def read(key):
        return docker("exec", cid, "cat", "/sys/fs/cgroup/" + key)

    quota, period = map(int, read("cpu.max").split())
    events = dict(line.split() for line in read("memory.events").splitlines())
    assert quota * 10 == period and int(read("memory.max")) == LIMIT
    assert int(read("memory.swap.max")) == int(read("memory.swap.current")) == 0
    assert all(int(events[k]) == 0 for k in ("oom", "oom_kill", "max"))
    peak = int(read("memory.peak"))
    assert 0 < peak < LIMIT
    return dict(
        quota_us=quota,
        period_us=period,
        limit_bytes=LIMIT,
        swap_bytes=0,
        peak_bytes=peak,
        events=events,
    )


def validate(base, catalogue, body):
    health, _ = request(base, "/health")
    assert health["rules_version"] == catalogue["rules_version"]
    assert health["revision"] == os.environ.get("GITHUB_SHA", "a" * 40)
    models, _ = request(base, "/models")
    assert models["aliases"] == catalogue["aliases"]
    assert models["models"].keys() == catalogue["models"].keys()
    for name, m in models["models"].items():
        assert m["standard"] == catalogue["models"][name]["standard"]
    metrics, _ = request(base, "/metrics")
    for key in ("training", "validation", "final"):
        assert metrics[key] == json.loads((ROOT / f"{key}.json").read_bytes())
    assert b"swagger" in request(base, "/docs")[0].lower()
    assert "post" in request(base, "/openapi.json")[0]["paths"]["/predict"]
    request(base, "/predict", {**body, "observation": [1]}, expected=422)
    request(base, "/predict", {**body, "model_id": "absent"}, expected=404)
    request(base, "/predict", {**body, "extra": "x" * 8192}, expected=413)
    counters = request(base, "/metrics")[0]["predictions_by_status"]
    assert all(counters[str(code)] > 0 for code in (200, 404, 413, 422))
    for origin in [*ORIGINS, "https://refused.invalid"]:
        request(base, "/health", origin=origin)
        request(
            base,
            "/predict",
            origin=origin,
            preflight=True,
            expected=200 if origin in ORIGINS else 400,
        )
        request(base, "/predict", body, origin=origin)
    print("Routes, catalogue, 422, 404 et CORS GET/POST + OPTIONS vérifiés")


def measure(base, catalogue, obs):
    times = {}
    for key, model in catalogue["models"].items():
        body = {"model_id": key, "observation": obs}
        cold, first = request(base, "/predict", body)
        assert cold["model_id"] == key and cold["sha256"] == model["standard"]["sha256"]
        q = cold["q_values"]
        assert (
            len(q) == 3
            and all(map(math.isfinite, q))
            and cold["action"] == q.index(max(q))
        )
        hot = []
        for _ in range(HOT):
            current, ms = request(base, "/predict", body)
            assert current == cold
            hot.append(ms)
        times[key] = dict(first_ms=first, hot_ms=hot)
    assert len(times) == 10
    return times


def main(tag):
    OUT.mkdir(parents=True, exist_ok=True)
    site = (OUT / "site").resolve()
    assert (site / "index.html").is_file()
    image = json.loads(docker("image", "inspect", tag))[0]
    if os.environ.get("GITHUB_ACTIONS") == "true":
        assert (
            image["Config"]["Labels"]["org.opencontainers.image.revision"]
            == os.environ["GITHUB_SHA"]
        )
    iid = image["Id"]
    packages = json.loads(
        docker(
            "run",
            "--rm",
            "--pull=never",
            "--network=none",
            iid,
            "python",
            "-c",
            """import importlib.metadata as meta, json, os, pathlib, sys
assert os.getuid() != 0 and sys.version_info[:2]==(3,12)
assert len(list(pathlib.Path("artifacts").rglob("*.onnx")))==10
assert len(list(pathlib.Path("live").glob("*.onnx")))==3
assert {p.name for p in pathlib.Path("src/serpentlab/training").iterdir()} == {
    "__init__.py", "observation.py"}
print(json.dumps({d.name.lower():d.version for d in meta.distributions()}))""",
        )
    )
    assert "onnxruntime" in packages and not any(
        k.startswith(
            (
                "torch",
                "nvidia",
                "cuda",
                "dvc",
                "mlflow",
                "stable-baselines",
                "onnxruntime-gpu",
            )
        )
        for k in packages
    )
    catalogue = json.loads((ROOT / "catalogue.json").read_bytes())
    obs = json.loads((ROOT / "prediction.json").read_bytes())["observation"]
    body = {"model_id": "best", "observation": obs}
    report = {"image": iid, "size_bytes": image["Size"], "packages": packages}
    with serve(iid, 8000) as (cid, base, startup):
        report.update(startup_ms=startup, container=cid)
        times = measure(base, catalogue, obs)
        hot = sorted(t for row in times.values() for t in row["hot_ms"])
        report.update(
            timings=times,
            n_hot=len(hot),
            median_ms=statistics.median(hot),
            p95_ms=hot[math.ceil(0.95 * len(hot)) - 1],
        )
        validate(base, catalogue, body)
        report["decisions"] = qualify(
            Service(
                base, "http://127.0.0.1:4173", os.environ.get("GITHUB_SHA", "a" * 40)
            )
        )
        before = docker("logs", cid).count("POST /predict ")
        subprocess.run(
            ["node", "scripts/api.mjs"],
            cwd="web",
            check=True,
            timeout=180,
            env={
                **os.environ,
                "SERPENTLAB_SITE": str(site),
                "SERPENTLAB_TEST_API": base,
            },
        )
        logs = docker("logs", cid)
        (OUT / "access.log").write_text(logs)
        sent = logs.count("POST /predict ") - before
        assert sent == 11, sent
        report.update(browser_posts=sent, **usage(cid))
    with serve(iid, 8081) as (cid, base, alternate):
        assert request(base, "/predict", body)[0]["model_id"] == "best-11000"
        report.update(port_8081_ms=alternate)
    with serve(iid, 8081, broken=True) as (_, base, _):
        request(base, "/predict", body, expected=503)
        print("503 vérifié avec modèles masqués")
    (OUT / "docker.json").write_text(json.dumps(report, indent=2))
    print({k: v for k, v in report.items() if k not in ("timings", "packages")})


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions required")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    main(parser.parse_args().image)
