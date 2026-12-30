import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { start, step, encode, standard, argmax } from "../src/engine.ts";
const cases = JSON.parse(readFileSync("../tests/fixtures/cas_reference.json"));
for (const c of cases)
  test(c.layout + " " + c.seed + " #" + c.step, () => {
    const { before, after } = c;
    const initial = start(c.layout, c.seed);
    const s = {
      ...standard,
      ...before,
      end_reason: null,
      steps: c.step,
      moves: c.step,
    };
    if (!c.step) assert.deepEqual(initial, s);
    assert.deepEqual(initial.obstacles, before.obstacles);
    assert.deepEqual(encode(s), new Float32Array(c.obs));
    const out = step(s, c.action);
    const { end_reason, width, height, steps, moves, ...snapshot } = out;
    assert.deepEqual(snapshot, after);
    assert.equal(end_reason === "inactivity", c.timeout);
    if (c.timeout) {
      assert.equal(c.reward, -0.002);
      assert.equal(c.terminal, false);
    } else assert.equal(Boolean(end_reason), c.terminal);
    assert.equal(steps, c.step + 1);
  });
test("three levels, first maximum and independent streams", () => {
  assert.equal(cases.length, 33);
  assert.equal(
    new Set(cases.filter((c) => c.step === 0).map((c) => c.layout)).size,
    3,
  );
  assert.equal(argmax([-1, -1, -2]), 0);
  const a = start("4x3", 456),
    b = structuredClone(a);
  step(a, 2);
  start("8x1", 1);
  assert.deepEqual(a, b);
  assert.deepEqual(start("4x3", 456), b);
});
test("released tail, collision, inactivity, victory and limit", () => {
  const s = {
    ...start("0x1", 1),
    body: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    direction: 2,
    target: [4, 4],
    since: 149,
  };
  assert.equal(step(s, 1).end_reason, "inactivity");
  assert.equal(step(s, 0).moves, 0);
  assert.equal(step(s, 0).end_reason, "out_of_bounds");
  assert.equal(
    step({ ...s, body: [...s.body, [0, 2]] }, 1).end_reason,
    "self_collision",
  );
  assert.equal(
    step(
      {
        ...s,
        width: 3,
        height: 2,
        body: [
          [2, 0],
          [1, 0],
          [0, 0],
          [0, 1],
          [1, 1],
        ],
        direction: 0,
        target: [2, 1],
      },
      2,
    ).end_reason,
    "win",
  );
  assert.equal(
    step({ ...s, steps: 1499, since: 1 }, 1).end_reason,
    "transition_limit",
  );
});
test("custom board and impossible terrain", () => {
  const s = start("4x3", 9007, { width: 19, height: 13 });
  assert.deepEqual(s.target, [0, 2]);
  assert.equal(step(s, 1).since, 1);
  assert.throws(() => start("4x3", 0, { width: 5, height: 3 }));
  assert.throws(() => start("0x1", 0, { width: 4, height: 3 }));
});
