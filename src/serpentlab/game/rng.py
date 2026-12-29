"""Independent prototype streams, represented by their unsigned 32-bit states."""

_MASK = 0xFFFFFFFF


def obstacle_seed(seed: int) -> int:
    return ((seed * 2654435761) & _MASK) ^ 0x9E3779B9 or 1


def food_seed(seed: int) -> int:
    return ((seed * 2246822519) & _MASK) ^ 0x85EBCA6B or 1


def draw(state: int, count: int) -> tuple[int, int]:
    """Return a candidate index and the advanced xorshift32 state."""
    state ^= (state << 13) & _MASK
    state ^= state >> 17
    state ^= (state << 5) & _MASK
    return (state * count) >> 32, state
