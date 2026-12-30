"""Never log provider exceptions, credentials or deploy hook URLs."""

import json
import logging
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

from public_api import Service, fetch, wait_for
from release import REPO, SHA, SITE, VERSION, allowed, digest, marker, require, target

RECEIPT = Path("runs/m06/deployment.json")


# Only the exact initial Static template created for this project.
SCAFFOLD = {
    "index.html": "fef10b4e06879d75c496c1ce3e89410bff1b77bf51220f21570255d1f214580e",
    "style.css": "789bfd541c9f06658ac410d968e9c39fa8c63a48a08643b36071b984c699a9f4",
    "README.md": "a81e47a732ffb00f0c9af0605d13a03c477f1ba725c6d7039b631ff2a8f676ba",
}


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
        len([k for k, v in query if k == "key" and v]) == 1
        and not any(k in {"ref", "imgURL"} for k, v in query),
        "Invalid parameters",
    )
    return parsed._replace(query=urlencode([*query, ("ref", sha)])).geturl()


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

    if VERSION not in names:
        require(
            info.sha == "32c743f9731fbf056dd77a9e9edb55a6b1a15fa7"
            and names == set(SCAFFOLD)
            and all(digest(cached(k)) == v for k, v in SCAFFOLD.items()),
            "Not the verified Static starter",
        )
        return names
    old = json.loads(cached(VERSION).read_bytes())
    require(
        old["project"] == REPO
        and old["space"] == space
        and old["origin"] == env["SPACE_ORIGIN"],
        "Unmanaged release",
    )
    require(
        re.fullmatch(SHA, old["commit"]) and old["commit"] != env["GITHUB_SHA"],
        "Already published",
    )
    require(
        env["M06_MODE"] == "paired" or not old["config"]["api"],
        "Cannot downgrade working pair",
    )
    require(set(old["files"]) | {VERSION} == names, "Unmanaged files")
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


def publish(env):
    from huggingface_hub import HfApi

    urls = target(env)
    sha = env["GITHUB_SHA"]
    stage("configuration")
    token = env.pop("HF_TOKEN", "")
    hook = env.pop("RENDER_DEPLOY_HOOK_URL", "")
    require(token, "Missing Hub token")
    if urls["api"]:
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
    if urls["api"]:
        stage("Render and API verification")
        deploy_api(hook, Service(urls["api"], env["SPACE_ORIGIN"], sha), record)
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


def stage(name):
    print("Checking", name, flush=True)


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    try:
        publish(os.environ)
    except Exception as exc:
        # The provider exception chain can include the complete deploy hook.
        sys.exit(f"Release stopped at the last reported stage ({type(exc).__name__}).")
