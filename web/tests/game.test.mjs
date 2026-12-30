import { test } from "node:test";
import assert from "node:assert/strict";
import { Lab, Match } from "../src/game.ts";
test("one turn per step, reject reversal, restore food stream", () => {
  const m = new Match("0x1", 22);
  const initial = { ...m.state, target: [7, 6] };
  m.state = initial;
  m.queue(2);
  m.queue(3);
  m.queue(1);
  m.advance();
  const next = m.state;
  assert.equal(next.score, 1);
  assert.notEqual(next.food_rng, initial.food_rng);
  m.back();
  assert.deepEqual(m.state, initial);
  m.queue(3);
  m.advance();
  assert.deepEqual(m.state, next);
});
test("paused and replaced requests cannot commit", async () => {
  const waiting = [];
  const l = new Lab(() => new Promise((r) => waiting.push(r)));
  l.choose({ model_id: "A" });
  l.choose({ model_id: "B" });
  waiting[0]({ action: 1 });
  await Promise.resolve();
  assert.equal(l.prediction, undefined);
  l.pause();
  waiting[1]({ action: 2 });
  await Promise.resolve();
  assert.equal(l.prediction, undefined);
  l.switchTo("human");
  const w = l.watch.state;
  l.human.queue(3);
  await l.next();
  assert.equal(l.human.state.steps, 1);
  assert.deepEqual(l.watch.state, w);
});
test("interleaved matches reproduce the same stream as solitary play", () => {
  const matches = [new Match("8x1", 20000), new Match("4x3", 20001)];
  const control = matches.map((m) => new Match(m.level, m.seed));
  const actions = [
    [0, 1, 0, 2, 0, 1, 2, 1],
    [2, 1, 0, 2, 1, 2, 2, 0],
  ];
  for (let i = 0; i < 8; i++)
    matches.forEach((m, j) => m.advance(actions[j][i]));
  control.forEach((m, j) => {
    for (const action of actions[j]) m.advance(action);
  });
  assert.deepEqual(matches, control);
});
test("two pending requests cannot commit a step twice", async () => {
  let resolve;
  const l = new Lab(() => new Promise((r) => (resolve = r)));
  l.model = { model_id: "A" };
  l.prediction = { q: [1, 0, 0], action: 0 };
  const slow = l.next();
  await l.next();
  assert.equal(l.watch.state.steps, 1);
  l.switchTo("human");
  resolve({ q: [0, 0, 1], action: 2 });
  await slow;
  assert.equal(l.prediction, undefined);
  assert.equal(l.human.state.steps, 0);
});
test("failed inference does not block a human match", async () => {
  const l = new Lab(async () => {
    throw Error("offline");
  });
  l.model = { model_id: "A" };
  await l.refresh();
  assert.ok(l.error);
  assert.equal(l.playing, false);
  l.switchTo("human");
  await l.next();
  assert.equal(l.human.state.steps, 1);
  assert.equal(l.watch.state.steps, 0);
});
