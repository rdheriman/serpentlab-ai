import assert from "node:assert/strict";
import { test } from "node:test";
import { start, step } from "../src/engine.ts";
import { atLimit, checked, natural, indexHash } from "../src/replay-data.ts";

test("the V1 viewing limit never changes natural outcomes or counters", () => {
  const base = { ...start("8x1", 40001), steps: 1499, moves: 1499 };
  const next = natural(base, 0);
  assert.equal(step(base, 0).end_reason, "transition_limit");
  assert.equal(next.end_reason, null);
  assert(atLimit(next, true));
  assert(!atLimit(next, false));
  assert.equal(natural(next, 0).steps, 1501);
  const expired = natural({ ...base, since: 149 }, 0);
  assert.equal(expired.end_reason, "inactivity");
  assert(!atLimit(expired, true));
  const hit = natural(
    {
      ...base,
      body: [
        [14, 7],
        [13, 7],
        [12, 7],
      ],
    },
    0,
  );
  assert.equal(hit.end_reason, "out_of_bounds");
  assert.equal(hit.moves, 1499);
  assert(!atLimit(hit, true));
});
test("a substituted replay index is rejected", async () => {
  await assert.rejects(checked('{"version":1}', indexHash), /incohérente/);
});
