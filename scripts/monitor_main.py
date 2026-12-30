"""Compare a public branch tip to the release using local Git objects only."""

import os
import re
import subprocess

from monitor_data import GIT, LIVE, NA, OK, REPO, REVIEW, Check, revision
from release import require

MAIN = "GitHub · main"
TOOLS = {
    "scripts/monitor_data.py",
    "scripts/monitor_live.py",
    "scripts/monitor_main.py",
    "scripts/monitor_report.py",
    "scripts/supervision.py",
    "scripts/test_supervision.py",
    "scripts/pyrightconfig.json",
    "scripts/remise.html",
    "scripts/remise.py",
    "web/scripts/delivery.mjs",
    "web/scripts/monitor.mjs",
}
# These helpers also run during publication. Only their reviewed M07 blobs qualify.
REVIEWED = {
    "scripts/public_api.py": "1a322e09a0e4f1ba7b37e5bd459f05e874d7c985",
    "scripts/release.py": "2bbce9f24225d4fe9b967dd6fe918f3baba13ac3",
}


def changes_since(base: str, tip: str) -> bytes:
    """Read local history without fetching missing objects or using the index."""

    def git(*args: str) -> bytes:
        return subprocess.run(
            ["git", "--no-replace-objects", *args],
            env={
                "PATH": os.environ["PATH"],
                "GIT_OPTIONAL_LOCKS": "0",
                "GIT_ALLOW_PROTOCOL": "",
                "GIT_NO_LAZY_FETCH": "1",
            },
            capture_output=True,
            check=True,
            timeout=10,
        ).stdout

    git("merge-base", "--is-ancestor", base, tip)
    # Both sides of a rename must qualify. NUL separation preserves all path bytes.
    return git(
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--ignore-submodules=none",
        "--raw",
        "--no-abbrev",
        "-z",
        base,
        tip,
        "--",
    )


def scope(raw: bytes) -> tuple[int, int]:
    """Count the entire tree delta and paths outside the documentation/tool list."""
    fields = raw.split(b"\0")
    require(fields.pop() == b"" and len(fields) % 2 == 0, "Incomplete diff")
    outside = 0
    for meta, path in zip(fields[::2], fields[1::2], strict=True):
        match = re.fullmatch(
            rb":([0-7]{6}) ([0-7]{6}) [0-9a-f]{40} ([0-9a-f]{40}) ([ADMT])", meta
        )
        if not match or not path:
            raise ValueError("Invalid diff")
        before, after, blob, status = match.groups()
        name = os.fsdecode(path)
        regular = (before, after) in {
            (b"000000", b"100644"),
            (b"100644", b"100644"),
            (b"100644", b"000000"),
        }
        documentation = name in {"README.md", "docs/architecture.svg"} or bool(
            re.fullmatch(r"docs/(?:[\w-]+/)*[\w.-]+\.md", name)
        )
        tool = name in TOOLS or REVIEWED.get(name) == blob.decode("ascii")
        if not regular or not (documentation or (tool and status in (b"A", b"M"))):
            outside += 1
    return len(fields) // 2, outside


def main_check(tip: str | None) -> Check:
    expected = f"Publication nº 13 · {GIT} ou descendant documentaire vérifié"
    source = REPO
    state = NA
    if not tip or revision(tip) != tip:
        result = "SHA de main indisponible"
    elif tip == GIT:
        state, result = OK, tip + " · commit publié"
    else:
        source += " · filiation et différence des arbres Git locaux"
        try:
            count, outside = scope(changes_since(GIT, tip))
        except (OSError, subprocess.SubprocessError, ValueError):
            result = tip + " · filiation ou périmètre non vérifié"
        else:
            if outside:
                state = REVIEW
                result = (
                    f"{tip} · changement non publié hors documentation et outils "
                    f"({outside}/{count} chemins). Vérifier l’impact applicatif."
                )
            else:
                state = OK
                result = tip + (
                    f" · descendant vérifié, documentation et outils ({count} chemins)"
                    if count
                    else " · descendant vérifié, arbre identique"
                )
    return Check(LIVE, MAIN, expected, result, source, state)
