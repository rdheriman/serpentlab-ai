import test from "node:test";
import assert from "node:assert/strict";
import {
  blank,
  initial,
  parse,
  layout,
  line,
  copyLevel,
} from "../src/evolution/terrain.ts";
import { levels, start, step, encode } from "../src/engine.ts";
import {
  matrix,
  observation,
  request,
  Check,
} from "../src/evolution/contract.ts";
import { empty } from "../src/live/memory.ts";

for (const level of levels)
  test("Independent custom adapter copies " + level, () => {
    const state = start(level, 40001),
      draft = copyLevel(level, 40001);
    assert.deepEqual(initial(draft), state);
    assert.deepEqual(start(level, 40001), state);
  });
for (const [width, height] of [
  [8, 8],
  [8, 30],
  [30, 8],
  [30, 30],
  [20, 20],
  [24, 13],
])
  test("Round trip and inactivity " + width + "×" + height, () => {
    const draft = blank(width, height);
    let a = initial(draft),
      b = initial(parse(JSON.stringify(draft)));
    assert.deepEqual(a, b);
    for (const turn of [1, 0, 2, 0, 2, 2, 0]) {
      a = step(a, turn);
      b = step(b, turn);
      assert.deepEqual(a, b);
    }
    assert.equal(
      step({ ...initial(draft), since: 149, target: [0, 0] }, 0).end_reason,
      "inactivity",
    );
  });
test("Locate invalid cells, enclosed head and inaccessible components", () => {
  const test = (changes) => layout({ ...blank(8, 8), ...changes });
  assert.throws(() => test({ walls: [[4, 4]] }), /colonne 5/);
  assert.throws(() => test({ head: [1, 3] }), /Corps/);
  assert.throws(
    () =>
      test({
        walls: [
          [0, 1],
          [0, 1],
        ],
      }),
    /répété/,
  );
  assert.throws(
    () =>
      test({
        walls: [
          [5, 4],
          [4, 3],
          [4, 5],
        ],
      }),
    /mouvement/,
  );
  assert.throws(() => test({ walls: line([6, 0], [6, 7]) }), /déconnectée/);
  assert.throws(
    () =>
      test({
        walls: Array.from({ length: 64 }, (_, n) => [
          n % 8,
          Math.floor(n / 8),
        ]).filter(([x, y]) => y !== 4 || x < 2 || x > 4),
      }),
    /pomme/,
  );
  assert.equal(
    test({
      walls: [
        [0, 0],
        [2, 0],
      ],
    }).impossible,
    true,
  );
  assert.equal(
    test({
      walls: [
        [0, 0],
        [1, 0],
      ],
    }).impossible,
    false,
  );
  assert.match(
    test({
      walls: [
        [4, 3],
        [4, 5],
        [0, 0],
      ],
    }).warning,
    /seul/,
  );
});
test("Strict format and upper bound", () => {
  for (const obj of [
    { width: 7 },
    { height: 31 },
    { width: 20.5 },
    { name: "" },
    { version: 2 },
    { head: [1] },
    { direction: 4 },
    { walls: [[5, -1]] },
    { seed: 39999 },
    { unexpected: true },
  ])
    assert.throws(() => parse(JSON.stringify({ ...blank(), ...obj })));
  assert.throws(() => parse(" ".repeat(32769)), /volumineux/);
  assert.throws(() => parse("bad"), /illisible/);
});
test("Current schemas plus an isolated synthetic rectangular matrix", () => {
  const s = start("8x1", 40010);
  assert.deepEqual(observation(s, "v1").vector, encode(s));
  assert.equal(observation(s, "v2").vector.length, 72);
  assert.deepEqual(observation(s, "v2").vector.slice(0, 57), encode(s));
  const schema = {
    width: 3,
    height: 2,
    channels: ["A", "B"],
    legend: "Synthetic",
  };
  assert.deepEqual(
    matrix(
      schema,
      Array.from({ length: 12 }, (_, i) => i),
    )[1],
    {
      name: "B",
      rows: [
        [6, 7, 8],
        [9, 10, 11],
      ],
    },
  );
  assert.throws(() => matrix(schema, [1, 2]));
});
test("Versioned public envelope and request lifetime", async () => {
  const check = new Check(),
    id = {
      agent: "T4-42-250016-Q07",
      weights: "fixture",
      session: "test",
      step: 1,
      version: "v2-test",
    };
  const s = start("8x1", 40010),
    m = empty(),
    body = request(id, s, m, "8x1");
  assert.deepEqual(request(id, { ...s, food_rng: 1 }, m, "8x1"), body);
  assert(
    !/food_rng|seed|trajectory|future|action|logits/.test(JSON.stringify(body)),
  );
  const send = (patch) =>
    check.run(body, 0, async () => ({ ...body, action: 0, ...patch }));
  assert.equal(await send({}), "agree");
  assert.equal(await send({ action: 2 }), "disagree");
  for (const patch of [
    { agent: "A6" },
    { version: "old" },
    { step: 2 },
    { session: "old" },
    { weights: "old" },
  ])
    assert.equal(await send(patch), "stale");
  assert.equal(
    await check.run(body, 0, async () => {
      throw Error();
    }),
    "unavailable",
  );
  assert.equal(
    await check.run(body, 0, () => new Promise(() => {}), 5),
    "timeout",
  );
  const late = check.run(
    body,
    0,
    () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ ...id, action: 2 }), 15),
      ),
  );
  assert.equal(await send({}), "agree");
  assert.equal(await late, "stale");
});
