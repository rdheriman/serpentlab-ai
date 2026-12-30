import assert from "node:assert/strict";
import { test } from "node:test";
import { describeAction } from "../src/ui.ts";

for (const [cap, straight, left, right] of [
  [0, "l’est", "le nord", "le sud"],
  [1, "le sud", "l’est", "l’ouest"],
  [2, "l’ouest", "le sud", "le nord"],
  [3, "le nord", "l’ouest", "l’est"],
]) {
  test("Direction annoncée depuis " + straight, () => {
    assert.equal(describeAction(cap, 0), "Tout droit vers " + straight);
    assert.equal(describeAction(cap, 1), "À gauche vers " + left);
    assert.equal(describeAction(cap, 2), "À droite vers " + right);
  });
}
