"""Explicit offline commands. Nothing runs without a subcommand."""

import argparse
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("export").add_argument("--reference", type=Path, required=True)
    for stage in ("validate", "freeze", "final", "track"):
        commands.add_parser(stage)
    args = parser.parse_args()
    match args.command:
        case "export":
            from .export import export

            export(args.reference)
        case "validate":
            from .validation import validate

            validate()
        case "freeze":
            from .protocol import freeze

            freeze()
        case "final":
            from .final import evaluate

            evaluate()
        case "track":
            from .trace import track

            track()
        case _:
            parser.error("Unknown stage")


if __name__ == "__main__":
    main()
