"""Never log provider exceptions, credentials or deploy hook URLs."""

import json
import logging
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

from gate_v2 import qualify
from public_api import Service, fetch, wait_for
from release import REPO, SHA, SITE, VERSION, allowed, digest, marker, require, target

RECEIPT = Path("runs/m06/deployment.json")


V1 = "2df8e53082e26170fd52ec071a404de3451a9e7c"
MANIFEST = "d9f126aea4e2fcf3a647b3ccbdbdc5d884ad6f530d36a82a51fb5dc6705cb40a"


def hook_url(hook, service, sha):
    parsed = urlsplit(hook)
    require(
        parsed.scheme == "https"
        and parsed.netloc == "api.render.com"
        and parsed.path == "/deploy/" + service
        and not parsed.fragment
        and re.fullmatch(r"srv-[a-z0-9]+", service)
        and re.fullmatch(SHA, sha),
        "Invalid destination",
    )
    query = parse_qsl(parsed.query, keep_blank_values=True, strict_parsing=True)
    require(
        sum(k == "key" for k, _ in query) == 1
        and any(k == "key" and v for k, v in query)
        and not any(k in {"ref", "imgURL"} for k, v in query),
        "Invalid parameters",
    )
    require(hook == parsed.geturl() and "#" not in hook, "Malformed hook")
    return hook + "&ref=" + sha


def previous(api, env):
    space = env["HF_SPACE"]
    info = api.space_info(space, timeout=20)
    require(
        info.id == space
        and info.private is False
        and info.sdk == "static"
        and not info.disabled,
        "Expected public Static Space",
    )
    host = info.host or ""
    require(
        host.rstrip("/") == env["SPACE_ORIGIN"] and info.sha == env["SPACE_PARENT"],
        "Space changed",
    )
    runtime = api.get_space_runtime(space)
    require(
        all(
            h in (None, "cpu-basic")
            for h in (runtime.hardware, runtime.requested_hardware)
        ),
        "Unexpected hardware",
    )
    names = {s.rfilename for s in info.siblings} - {".gitattributes"}

    def cached(name):
        return Path(
            api.hf_hub_download(
                repo_id=space, filename=name, repo_type="space", revision=info.sha
            )
        )

    require(VERSION in names and digest(cached(VERSION)) == MANIFEST, "Unexpected V1")
    old = json.loads(cached(VERSION).read_bytes())
    require(
        old["project"] == REPO
        and old["space"] == space
        and old["origin"] == env["SPACE_ORIGIN"],
        "Unmanaged release",
    )
    require(
        old["commit"] == V1 and old["commit"] != env["GITHUB_SHA"],
        "Already published",
    )
    require(
        env["M06_MODE"] == "paired" or not old["config"]["api"],
        "Cannot downgrade working pair",
    )
    managed = set(old["files"]) | {VERSION}
    require(managed <= names, "Missing V1 files")
    require(not (names - managed) & marker(env, SITE)["files"].keys(), "Path conflict")
    for name, expected in old["files"].items():
        require(
            allowed(name) and digest(cached(name)) == expected, "Remote edits detected"
        )
    return set(old["files"])


def deploy_api(url, service, record):
    code, _, raw = fetch(url, data=b"", timeout=30)
    require(200 <= code < 300, "Render rejected request")
    reply = json.loads(raw)
    identifier = reply.get("deploy", reply).get("id")
    require(re.fullmatch(r"dep-[A-Za-z0-9-]+", identifier or ""), "Unknown deployment")
    record["render_deploy"] = identifier
    save(record)
    wait_for(service.ready, 720, 15)
    record["first_ms"] = service.validate()
    record["decisions"] = qualify(service)
    save(record)


def commit_site(api, env, old):
    from huggingface_hub import CommitOperationAdd, CommitOperationDelete

    space = env["HF_SPACE"]
    files = {p.relative_to(SITE).as_posix(): p for p in SITE.rglob("*") if p.is_file()}
    operations = [
        CommitOperationAdd(path_in_repo=k, path_or_fileobj=v)
        for k, v in sorted(files.items())
    ]
    operations.extend(
        CommitOperationDelete(path_in_repo=k) for k in sorted(old - files.keys())
    )
    commit = api.create_commit(
        repo_type="space",
        repo_id=space,
        operations=operations,
        parent_commit=env["SPACE_PARENT"],
        commit_message="Publish SerpentLab " + env["GITHUB_SHA"],
    )
    require(re.fullmatch(SHA, commit.oid), "Invalid Hub revision")
    return commit.oid


def save(record):
    RECEIPT.parent.mkdir(exist_ok=True, parents=True)
    RECEIPT.write_text(json.dumps(record, indent=2) + "\n")
    print(json.dumps(record), flush=True)


def verify_main(sha):
    # Read the public Git ref directly, without an anonymous REST API quota.
    ref = "refs/heads/main"
    result = subprocess.run(
        ["git", "ls-remote", "--exit-code", "https://github.com/" + REPO, ref],
        env={"GIT_TERMINAL_PROMPT": "0", "PATH": os.environ["PATH"]},
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    require(result.stdout.splitlines() == [f"{sha}\t{ref}"], "Outdated commit")


def unchanged(api, env):
    target(env)
    require(
        api.space_info(env["HF_SPACE"], timeout=20).sha == env["SPACE_PARENT"],
        "Space revision changed",
    )
    verify_main(env["GITHUB_SHA"])


def configured_v1(origin):
    import hashlib

    status, _, raw = fetch(origin + "/" + VERSION)
    return status == 200 and hashlib.sha256(raw).hexdigest() == MANIFEST


def publish(env):
    from huggingface_hub import HfApi

    urls = target(env)
    sha = env["GITHUB_SHA"]
    stage("configuration")
    token = env.pop("HF_TOKEN", "")
    hook = env.pop("RENDER_DEPLOY_HOOK_URL", "")
    require(token, "Missing Hub token")
    hook = hook_url(hook, env["RENDER_SERVICE_ID"], sha)
    require(
        json.loads((SITE / VERSION).read_bytes()) == marker(env, SITE),
        "Package modified",
    )
    stage("main")
    verify_main(sha)
    stage("Space and write access")
    api = HfApi(endpoint="https://huggingface.co", token=token)
    api.auth_check(env["HF_SPACE"], repo_type="space", write=True)
    stage("Space revision and inventory")
    old = previous(api, env)
    record = {
        "sha": sha,
        "site_sha256": env["SITE_SHA"],
        "space": env["HF_SPACE"],
        "origin": env["SPACE_ORIGIN"],
        "previous": env["SPACE_PARENT"],
        **urls,
    }
    save(record)
    origin = env["SPACE_ORIGIN"]
    require(configured_v1(origin), "Site V1 changed")
    current = Service(urls["api"], origin, V1)
    wait_for(current.ready, 150)
    current.prediction()
    service = Service(urls["api"], origin, sha)
    stage("Render and API verification")
    unchanged(api, env)
    deploy_api(hook, service, record)
    stage("V1 browser against new API")
    require(configured_v1(origin), "V1 changed")
    subprocess.run(
        ["node", "scripts/api.mjs"],
        cwd="web",
        check=True,
        timeout=180,
        env={
            "PATH": os.environ["PATH"],
            "HOME": os.environ["HOME"],
            "SERPENTLAB_PUBLIC": origin,
            "API_ORIGIN": urls["api"],
        },
    )
    require(service.ready(), "API revision changed")
    unchanged(api, env)
    stage("Space commit")
    revision = commit_site(api, env, old)
    record["space_revision"] = revision
    save(record)
    stage("public files")
    require(
        api.space_info(env["HF_SPACE"], token=False, timeout=20).sha == revision,
        "Unexpected published revision",
    )

    def live():
        # The Static host adds script and social metadata to the HTML head.
        # Verify the stored HTML separately and load the served version in Chromium.
        for name in [VERSION, "config.js", "inference.js"]:
            code, _, body = fetch(
                env["SPACE_ORIGIN"] + "/" + name + "?revision=" + revision
            )
            if code != 200 or body != (SITE / name).read_bytes():
                return False
        return True

    stored = api.hf_hub_download(
        repo_id=env["HF_SPACE"],
        repo_type="space",
        revision=revision,
        filename="index.html",
        token=False,
    )
    require(digest(Path(stored)) == digest(SITE / "index.html"), "HTML mismatch")
    wait_for(live, 300)
    require(service.ready(), "Service changed")
    record["manifest_sha256"] = digest(SITE / VERSION)
    save(record)


def stage(name):
    print("Checking", name, flush=True)


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    try:
        publish(os.environ)
    except Exception as exc:
        # The provider exception chain can include the complete deploy hook.
        sys.exit(f"Release stopped at the last reported stage ({type(exc).__name__}).")
