import { test } from "node:test";
import assert from "node:assert/strict";
import { ArithmeticError, arithmetic, SqliteGammaStore, type MachineDefinition } from "../src/index.ts";

test("integer operations agree with exact arithmetic or stop before returning an unsafe result", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const numbers = [-max, -max + 1, -1e12, -101, -7, -1, 0, 1, 3, 100, 1e12, max - 1, max];
  for (const a of numbers) for (const b of numbers) {
    const x = BigInt(a), y = BigInt(b);
    for (const [op, exact] of [["+", x + y], ["-", x - y], ["*", x * y], ["/", y && x / y]] as const) {
      if ((op === "/" && !y) || exact > BigInt(max) || exact < -BigInt(max)) {
        assert.throws(() => arithmetic(op, a, b), ArithmeticError);
      } else {
        assert.equal(arithmetic(op, a, b), Number(exact));
      }
    }
  }
  for (const invalid of [NaN, -Infinity, 0.5, max + 1]) {
    assert.throws(() => arithmetic("*", invalid, 0), ArithmeticError);
    assert.throws(() => arithmetic("/", 1, invalid), ArithmeticError);
  }
  assert.equal(arithmetic("+", "bank/", "id"), "bank/id");
  // @ts-expect-error JavaScript callers must not coerce mixed operands to a string.
  assert.throws(() => arithmetic("+", "bank/", 1), ArithmeticError);
});

test("an overflowing timer or lease cannot partially commit its row group", t => {
  const machine: MachineDefinition<{ tag: string }, number> = {
    name: "Delay", version: 1, terminalTags: new Set(),
    init(delayMs, next) {
      return {
        entered: true, nextState: { tag: "Waiting" }, emits: [], cancelledAttempts: [],
        timers: [{ name: "Expired", delayMs }],
        outboxCmds: [{ kind: "Service.read", payload: {}, readonly: true, attemptId: next(), timeoutMs: 100 }],
      };
    },
    step() { return assert.fail("no event expected"); },
  };
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 1000 });
  t.after(() => store.close());
  const limit = Number.MAX_SAFE_INTEGER;
  assert.throws(() => store.createInstance(machine, "bad", limit), ArithmeticError);
  assert.equal(store.getState("bad"), null);
  assert.equal(store.db.prepare("SELECT 1 FROM outbox").get(), undefined);
  store.createInstance(machine, "ok", 200);
  assert.throws(() => store.claimPendingOutbox("ok", limit), ArithmeticError);
  assert.equal(store.db.prepare("SELECT status FROM outbox").get()?.status, "Pending");
  assert.equal(store.claimPendingOutbox("ok", 1000).length, 1);
});
