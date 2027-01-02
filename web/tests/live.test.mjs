import { test } from "node:test";
import assert from "node:assert/strict";
import { start, encode, argmax } from "../src/engine.ts";
import { exact, Grid, natural, observe, visible } from "../src/live/grid.ts";
import { Session, select } from "../src/live/session.ts";
import { empty } from "../src/live/memory.ts";
import { agents } from "../src/live/model.ts";
const config = { agent: agents[2], level: "0x1", seed: 40010 };
const base = start(config.level, config.seed);
const fixed = (policy) => ({
  policy,
  run: async () => ({ obs: null, raw: 0, q: [1, 1, 0] }),
});

test("live versions retain the V1 prefix and reject unvalidated adapters", () => {
  const v = visible(base),
    g = new Grid(v);
  const features = observe("v2", g, v);
  assert.equal(features.length, 72);
  assert.deepEqual(features.slice(0, 57), encode(base));
  assert.throws(() => observe("v3", g, v));
  assert.throws(() => observe("v2", g, { ...v, width: 16 }));
  assert.equal(argmax([1, 0, 1]), 0);
  for (const seed of [-1, 39999, 40050, 40010.5])
    assert.throws(() => new Session({ ...config, seed }, fixed("Q07")));
});

test("last legal fruit resets inactivity at step 1500, natural endings take priority", () => {
  const last = { ...base, steps: 1499, moves: 1499, since: 149 };
  const fed = natural({ ...last, target: [8, 7] }, 0);
  assert.deepEqual(
    [fed.steps, fed.score, fed.since, fed.end_reason],
    [1500, 1, 0, null],
  );
  assert.equal(fed.body.length, 4);
  assert.equal(natural(fed, 0).steps, 1501);
  assert.equal(
    natural({ ...last, target: [0, 0] }, 0).end_reason,
    "inactivity",
  );
  assert.equal(
    natural({ ...last, obstacles: [[8, 7]] }, 0).end_reason,
    "obstacle",
  );
});
test("the departing tail is free and growth keeps every segment", () => {
  const v = visible({
    ...base,
    body: [
      [7, 7],
      [7, 8],
      [8, 8],
      [8, 7],
    ],
    target: [7, 6],
  });
  const g = new Grid(v),
    root = g.node(v);
  assert.equal(g.project(root, 0).body.length, 4);
  assert.equal(g.project(root, 1).body.length, 5);
  assert.equal(g.project(root, 2), null);
  assert.equal(g.project(root, 1).target, 0);
  assert.equal(natural({ ...base, ...v }, 0).end_reason, null);
});
for (const policy of ["Q07", "D0", "A6", "A0"]) {
  test(policy + " is invariant to hidden generator state", () => {
    const decide = (s) => {
      const board = visible(s),
        g = new Grid(board);
      assert(!("food_rng" in board) && !("seed" in board));
      return select(
        policy,
        g,
        g.node(board),
        policy === "A6" ? null : [0, 1, 2],
        policy === "A6" ? null : 2,
        empty(),
      );
    };
    assert.deepEqual(decide(base), decide({ ...base, food_rng: 1 }));
    if (policy !== "A6")
      assert.throws(() =>
        select(policy, new Grid(visible(base)), null, null, null, empty()),
      );
  });
}

for (const policy of ["Q07", "D0"]) {
  test(
    policy +
      " does not consume a route until commit, with exact rewind and invalidation",
    async () => {
      const game = new Session(config, fixed(policy));
      // Inject a controlled checkpoint solely to force a stale expected position.
      const g = new Grid(visible(base));
      const node = g.node(visible({ ...base, since: 1 }));
      for (const invalid of [false, true]) {
        const s = new Session(config, fixed(policy));
        s.state.since = 1;
        Object.assign(s.memory, {
          plan: "000",
          expected: invalid ? "stale" : exact(node),
        });
        const initial = structuredClone(s.memory);
        const [a, b] = await Promise.all([s.inspect(), s.inspect()]);
        assert.equal(a, b);
        assert.equal(a.decision.invalid, invalid);
        assert.deepEqual(s.memory, initial);
        if (!invalid) assert.equal(a.next.plan, "00");
        else assert.notEqual(a.next.plan, "00");
        await s.advance();
        const saved = structuredClone([s.state, s.memory]);
        await s.advance();
        await s.restore(1);
        assert.deepEqual([s.state, s.memory], saved);
        await s.restore(0);
        assert.equal((await s.inspect()).decision.invalid, invalid);
      }
      assert.deepEqual(game.memory, empty());
      const commits = await Promise.allSettled([
        game.advance(),
        game.advance(),
      ]);
      assert.equal(commits.filter((x) => x.status === "fulfilled").length, 1);
      assert.equal(game.state.steps, 1);
    },
  );
}

test("independent geometry sessions restore across growth and multiple checkpoints", async () => {
  const network = {
    policy: "A6",
    run: async () => ({ q: null, obs: null, raw: null }),
  };
  const run = async (reverse) => {
    const games = [40010, 40011].map(
      (seed) => new Session({ ...config, agent: "A6", seed }, network),
    );
    for (let i = 0; i < 100; i++)
      await Promise.all(
        (reverse ? games.slice().reverse() : games).map((s) => s.advance()),
      );
    const saved = structuredClone(games.map((s) => [s.state, s.memory]));
    const one = games[0];
    assert(one.state.score > 0);
    assert.equal((await one.inspect()).decision.q, null);
    await assert.rejects(one.restore(101));
    await one.restore(33);
    await one.restore(100);
    assert.deepEqual([one.state, one.memory], saved[0]);
    await one.restore(33);
    while (one.state.steps < 100) await one.advance();
    assert.deepEqual(
      games.map((s) => [s.state, s.memory]),
      saved,
    );
    return saved;
  };
  assert.deepEqual(await run(false), await run(true));
});
