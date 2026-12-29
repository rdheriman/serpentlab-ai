"""Deterministic, in-memory SerpentLab game."""

from .config import Board, Cell, Difficulty
from .state import Action, Direction, EndReason, GameState
from .terrain import is_accessible, validate_terrain
from .transitions import Game, step

__all__ = [
    "Action",
    "Board",
    "Cell",
    "Difficulty",
    "Direction",
    "EndReason",
    "Game",
    "GameState",
    "is_accessible",
    "step",
    "validate_terrain",
]
