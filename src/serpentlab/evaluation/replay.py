"""Greedy or uniform play on M01 with non-invasive collision diagnostics."""

from collections import deque
from dataclasses import dataclass, replace
from random import Random

from serpentlab.game import Action, Difficulty, EndReason, Game, GameState, step
from serpentlab.inference.runtime import Policy, action
from serpentlab.training.campaign.progression import Position, final_period, position
from serpentlab.training.observation import Observation, encode

from .files import LIMIT, RANDOM, RULES, Record, check

COLLISIONS = (EndReason.OUT_OF_BOUNDS, EndReason.SELF_COLLISION, EndReason.OBSTACLE)
RANDOM_STREAM = "serpentlab-v1-uniform"


@dataclass(frozen=True)
class Frame:
    index: int
    before: GameState
    q: Observation
    choice: int
    after: GameState


def alternatives(before: GameState) -> list[int]:
    """Only collision-free on this transition. The engine handles tail release."""
    return [
        int(a) for a in Action if step(replace(before), a).end_reason not in COLLISIONS
    ]


def snapshot(s: GameState) -> Record:
    return {
        "body": list(s.body),
        "direction": int(s.direction),
        "target": s.target,
        "obstacles": sorted(s.obstacles),
        "food_rng": s.food_rng,
        "since": s.since,
        "score": s.score,
        "end_reason": s.end_reason,
    }


def describe(frame: Frame) -> Record:
    return {
        "step": frame.index,
        "before": snapshot(frame.before),
        "action": frame.choice,
        "q_values": frame.q.tolist(),
        "safe_actions": alternatives(frame.before),
        "after": snapshot(frame.after),
    }


def examine(frames: list[Frame]) -> Record:
    last = frames[-1]
    check(last.after.end_reason in COLLISIONS, "Expected a collision")
    safe = alternatives(last.before)
    check(
        last.choice not in safe
        and step(replace(last.before), last.choice) == last.after,
        "Counterfactual diverged from actual step",
    )
    branch = None
    if not safe:
        for f in reversed(frames[:-1][-10:]):
            if len(alternatives(f.before)) >= 2:
                branch = describe(f)
                break
    return {
        "alternatives": len(safe),
        "last_branch": branch,
        "branch_steps_back": last.index - branch["step"] if branch else None,
        "terminal": describe(last),
    }


def detour(frames: list[Frame]) -> list[Record]:
    """Find an obstacle blocking a direct approach followed by a successful detour."""
    target = frames[-1].before.target
    if target is None:
        return []
    tx, ty = target
    for i, f in enumerate(frames[:-1]):
        if f.before.target != target or f.before.score != frames[-1].before.score:
            continue
        x, y = f.before.body[0]
        nx, ny = f.after.body[0]
        if abs(tx - nx) + abs(ty - ny) <= abs(tx - x) + abs(ty - y):
            continue
        if any(
            (x == tx == ox and min(y, ty) < oy < max(y, ty))
            or (y == ty == oy and min(x, tx) < ox < max(x, tx))
            for ox, oy in f.before.obstacles
        ):
            return [describe(item) for item in frames[i:]]
    return []


def play(
    name: str,
    policy: Policy | None,
    level: Difficulty,
    seed: int,
    *,
    diagnostics: list[Record] | None = None,
    examples: Record | None = None,
) -> Record:
    check((policy is None) == (name == RANDOM), "Agent identity")
    game = Game(level, seed)
    rng = Random(f"{RANDOM_STREAM}/{level.value}/{seed}") if policy is None else None
    history: deque[Position] = deque([position(game.state)], maxlen=150)
    frames: deque[Frame] = deque(maxlen=11)
    identity = {"model_id": name, "difficulty": level.value, "seed": seed}
    actions: list[int] = []
    moves = 0
    for i in range(1, LIMIT + 1):
        before = game.state
        if policy is not None:
            q = policy.predict(encode(before))[0]
            choice = action(q)
            after = game.step(choice)
            if diagnostics is not None:
                frames.append(Frame(i, before, q, choice, after))
                if (
                    examples is not None
                    and "detour" not in examples
                    and after.score > before.score
                    and before.obstacles
                ):
                    trace = detour(list(frames))
                    if trace:
                        examples["detour"] = {**identity, "frames": trace}
        else:
            if rng is None:
                raise ValueError("Missing action stream")
            choice = rng.randrange(3)
            after = game.step(choice)
        actions.append(choice)
        moves += int(after.body[0] != before.body[0])
        history.append(position(after))
        if after.done:
            break
    reason = game.state.end_reason or "transition_limit"
    if diagnostics is not None and reason in COLLISIONS:
        diagnosis = {**identity, "reason": reason, **examine(list(frames))}
        diagnostics.append(diagnosis)
        if examples is not None:
            examples.setdefault(
                "avoidable" if diagnosis["alternatives"] else "trapped", diagnosis
            )
    result: Record = {
        **identity,
        "score": game.state.score,
        "transitions": len(actions),
        "moves": moves,
        "reason": reason,
        "period": final_period(list(history)),
    }
    if diagnostics is not None:
        result["actions"] = actions
    return result


def prediction(example: Record) -> Record:
    from serpentlab.game import Board, Direction

    frame = example["terminal"]
    state = frame["before"]
    rebuilt = GameState(
        board=Board(),
        body=tuple(state["body"]),
        obstacles=frozenset(state["obstacles"]),
        direction=Direction(state["direction"]),
        target=state["target"],
        score=state["score"],
        since=state["since"],
        food_rng=state["food_rng"],
    )
    return {
        "model_id": example["model_id"],
        "rules_version": RULES,
        "seed": example["seed"],
        "difficulty": example["difficulty"],
        "step": frame["step"],
        "observation": encode(rebuilt).tolist(),
        "q_values": frame["q_values"],
        "action": frame["action"],
    }
