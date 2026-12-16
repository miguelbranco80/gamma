import assert from "node:assert/strict";
import { test } from "node:test";
import { ArithmeticError, arithmetic as exact } from "../../runtime/src/index.ts";
import { arithmetic, sameValue, inspect } from "../../compiler/bin/model/value-probe.mjs";

function invert(op, a, b, target) {
  return inspect(() => sameValue(arithmetic(op, a, b), target));
}

test("a suggested operand can really produce that value with the other fixed", () => {
  let checks = 0;
  for (const op of ["+", "-", "*", "/"]) {
    for (let a = -8; a <= 8; a++) for (let b = -8; b <= 8; b++) for (let want = -8; want <= 8; want++) {
      if (op === "/" && b === 0) continue;
      const v = exact(op, a, b);
      const { pairs, result } = invert(op, a, b, want);
      assert.equal(result, v === want);
      // Value collisions may suggest an edit to the unrelated operand.
      // Exclude those from this test of a single inverse step.
      if (a === b || [a, b].some(x => x === v || x === want)) continue;
      for (const x of pairs.get(a) ?? []) assert.equal(exact(op, x, b), want);
      for (const y of pairs.get(b) ?? []) assert.equal(exact(op, a, y), want);
      checks++;
    }
  }
  assert.ok(checks > 10000);
  assert.ok(invert("/", 50, 3, -7).pairs.get(50).has(-21));
  assert.ok(invert("/", 50, 3, -7).pairs.get(3).has(-7));
  assert.ok(!invert("*", 14, 3, 11).pairs.has(14));
});

test("concatenation, arithmetic chains, range checks and independent observers", () => {
  const { pairs } = inspect(() => {
    const amount = arithmetic("*", 19, 7);
    const inner = invert("+", "user-", "B", "user-A");
    assert.ok(inner.pairs.get("B").has("A"));
    assert.ok(!inner.pairs.has(19));
    return sameValue(86417, arithmetic("+", amount, 2));
  });
  assert.ok(pairs.get(19).has(12345));
  assert.ok(!pairs.has("B"));
  assert.ok(invert("+", "A", "-key", "B-key").pairs.get("A").has("B"));
  assert.ok(!invert("+", "A", "-key", "B-book").pairs.has("A"));
  assert.ok(!invert("/", 4, 2, Number.MAX_SAFE_INTEGER).pairs.has(4));
  assert.throws(() => invert("/", 10, 0, 0), ArithmeticError);
  assert.throws(() => invert("+", Number.MAX_SAFE_INTEGER, 1, 0), ArithmeticError);
  assert.equal(inspect(() => arithmetic("+", 7, 4)).pairs.size, 0);
});
