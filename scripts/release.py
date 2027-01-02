"""Bind the exact production configuration and site inventory to one Actions run."""

import hashlib
import json
import os
import re
import sys
import tarfile
from functools import cache
from pathlib import Path

REPO = "rdheriman/serpentlab-ai"
ROOT = Path("runs/m05")
SITE = ROOT / "site"
VERSION = "release.json"
SHA = r"[a-f0-9]{40}"
FILES = {
    "README.md",
    "NOTICE.txt",
    "config.js",
    "index.html",
    "inference.js",
    "serpentlab.svg",
}


@cache
def v1_files() -> frozenset[str]:
    """Read only during packaging so supervision can report a missing manifest."""
    return frozenset(
        "m03/" + line.split("  ")[1]
        for line in Path("artifacts/m03/v1.sha256").read_text().splitlines()
    )


def require(condition: object, message: str) -> None:
    if not condition:
        raise ValueError(message)


def digest(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def target(env):
    require(
        env.get("GITHUB_REPOSITORY") == REPO
        and env.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
        and env.get("GITHUB_REF") == "refs/heads/main"
        and env.get("PUBLISH") == "true"
        and env.get("GITHUB_RUN_ATTEMPT") == "1",
        "Manual publication on main required",
    )
    sha = env["GITHUB_SHA"]
    require(
        re.fullmatch(SHA, sha) and env["M06_FREE_SHA"] == sha,
        "Verify the free quota for this commit",
    )
    require(re.fullmatch(r"[1-9][0-9]*", env["GITHUB_RUN_ID"]), "Invalid run")
    for key, expected in {
        "HF_SPACE": "rdherimanana/serpentlab-ai",
        "SPACE_ORIGIN": "https://rdherimanana-serpentlab-ai.static.hf.space",
        "RENDER_SERVICE_ID": "srv-dcqbnqrl550s73b949n0",
        "API_ORIGIN": "https://serpentlab-api-91vi.onrender.com",
        "M06_MODE": "paired",
        "SPACE_PARENT": "247d301b08caa7ab73a8e6f5ced866f00a39b74f",
    }.items():
        require(env[key] == expected, "Check production target " + key)
    repo = "https://github.com/" + REPO
    return {
        "api": env["API_ORIGIN"],
        "apiV2": env["API_ORIGIN"] + "/v2/decide",
        "repository": repo,
        "pipeline": repo + "/actions/runs/" + env["GITHUB_RUN_ID"],
    }


def config(env):
    return "globalThis.SERPENTLAB ??= " + json.dumps(target(env)) + ";\n"


def inventory(site):
    return {
        f.relative_to(site).as_posix(): digest(f)
        for f in sorted(site.rglob("*"))
        if f.is_file() and f != site / VERSION
    }


@cache
def resources():
    return {
        name.replace("compat/", "assets/", 1): expected
        for expected, name in (
            line.split("  ")
            for line in Path("resources/v2.sha256").read_text().splitlines()
        )
        if name.startswith(("live/", "replay/", "study/", "story/", "compat/"))
    }


def allowed(name):
    return name in FILES | v1_files() | resources().keys() | {
        "story/catalogue.json"
    } or bool(
        re.fullmatch(r"assets/[\w-][\w.-]*\.(?:css|js|woff2|wasm)", name, re.ASCII)
    )


def marker(env, site):
    return {
        "project": REPO,
        "commit": env["GITHUB_SHA"],
        "space": env["HF_SPACE"],
        "origin": env["SPACE_ORIGIN"],
        "config": target(env),
        "files": inventory(site),
    }


def extract(archive, destination, env):
    require(digest(archive) == env["SITE_SHA"], "Site checksum mismatch")
    public = env.get("PUBLISH") == "true"
    names = set()
    size = 0
    with tarfile.open(archive, "r:gz") as bundle:
        for item in bundle:
            name = item.name.removeprefix("./")
            require(
                name not in names and len(names) < 100, "Repeated or excessive entries"
            )
            names.add(name)
            if item.isdir():
                require(
                    name
                    in {
                        ".",
                        "assets",
                        "m03",
                        "m03/models",
                        "replay",
                        "live",
                        "story",
                        "study",
                    },
                    "Unexpected directory",
                )
                continue
            require(
                item.isreg()
                and not item.issparse()
                and (allowed(name) or (public and name == VERSION)),
                "Unexpected site file",
            )
            size += item.size
            require(0 < item.size and size <= 32 * 1024 * 1024, "Invalid site size")
        require(
            FILES | v1_files() | resources().keys() | {"story/catalogue.json"} <= names
            and sum(n.endswith(".wasm") for n in names) == 1,
            "Incomplete site",
        )
        destination.mkdir()
        bundle.extractall(destination, filter="data")
    require(
        (destination / "README.md").read_bytes() == Path("web/space.md").read_bytes(),
        "Unexpected Space metadata",
    )
    for name, expected in resources().items():
        require(digest(destination / name) == expected, "Altered V2 resource")
    if public:
        require(
            (destination / "config.js").read_text() == config(env),
            "Unexpected public configuration",
        )
        require(
            json.loads((destination / VERSION).read_bytes())
            == marker(env, destination),
            "Unexpected release",
        )
    else:
        require(
            (destination / "config.js").read_bytes()
            == Path("web/public/config.js").read_bytes(),
            "Expected autonomous site",
        )
    print("Verified site", digest(archive))


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["configure"]:
            (SITE / "config.js").write_text(config(os.environ))
        case ["seal"]:
            (SITE / VERSION).write_text(
                json.dumps(marker(os.environ, SITE), sort_keys=True, indent=2) + "\n"
            )
        case ["extract"]:
            extract(ROOT / "site.tar.gz", SITE, os.environ)
        case _:
            raise SystemExit("Expected configure, seal or extract")
