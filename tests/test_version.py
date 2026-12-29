from importlib.metadata import version

import serpentlab


def test_version_matches_installed_metadata() -> None:
    assert serpentlab.__version__ == version("serpentlab")
