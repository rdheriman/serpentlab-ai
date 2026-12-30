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
    require(
        re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*/serpentlab-ai", env["HF_SPACE"]),
        "Invalid Space",
    )
    require(
        re.fullmatch(
            r"https://[a-z0-9][a-z0-9-]*\.static\.hf\.space", env["SPACE_ORIGIN"]
        ),
        "Invalid direct origin",
    )
    require(re.fullmatch(SHA, env["SPACE_PARENT"]), "Verify the current Space revision")
    if env["M06_MODE"] == "paired":
        require(
            re.fullmatch(
                r"https://[a-z0-9][a-z0-9-]*\.onrender\.com", env["API_ORIGIN"]
            ),
            "Invalid API origin",
        )
        require(
            re.fullmatch(r"srv-[a-z0-9]+", env["RENDER_SERVICE_ID"]), "Invalid service"
        )
    else:
        require(
            env["M06_MODE"] == "standalone"
            and not env["API_ORIGIN"]
            and not env["RENDER_SERVICE_ID"],
            "Invalid fallback",
        )
    repo = "https://github.com/" + REPO
    return {
        "api": env["API_ORIGIN"],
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


def allowed(name):
    return name in FILES | v1_files() or bool(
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
                    name in {".", "assets", "m03", "m03/models"}, "Unexpected directory"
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
            FILES | v1_files() <= names
            and sum(n.endswith(".wasm") for n in names) == 1,
            "Incomplete site",
        )
        destination.mkdir()
        bundle.extractall(destination, filter="data")
    require(
        (destination / "README.md").read_bytes() == Path("web/space.md").read_bytes(),
        "Unexpected Space metadata",
    )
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
            Path("web/dist/config.js").write_text(config(os.environ))
        case ["seal"]:
            (SITE / VERSION).write_text(
                json.dumps(marker(os.environ, SITE), sort_keys=True, indent=2) + "\n"
            )
        case ["extract"]:
            extract(ROOT / "site.tar.gz", SITE, os.environ)
        case _:
            raise SystemExit("Expected configure, seal or extract")
