// Experiment 2 Torture Tests & TS-vs-Gamma Parity Suite (`04-bench/exp2-payout/`):
//   1. Torture Test A: v1 -> v2 live upgrade mid-Checking (after Budget finished, while Compliance
//      is still in flight) + crash + duplicate old v1 reply delivered twice right around original 30s deadline.
//   2. Torture Test A2: same upgrade where Compliance hangs past original 30s deadline -> original
//      timer fires without reset, cancels ONLY Compliance, lands in Rejected("checks_timed_out").
//   3. Torture Test B: 8-day outage past 7-day bank idempotency retention -> ZERO second payout,
//      routes directly to durable NeedsReconciliation("payout:...").
//   4. Fail-fast parallel cancellation: Budget fails in 5ms while Compliance hangs -> Draining cancels
//      Compliance immediately and fences off late Compliance reply.
//   5. Exact observable trace parity between `tsBaselinePayoutFlow` and `payoutFlowMachine` across 4 scenarios.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  createRunner,
  NONE,
  some,
  SqliteGammaStore,
  type MachineDefinition,
  type OutboxClaim,
  type SendReply,
  type StateTag,
} from "@gamma/runtime";
import {
  payoutFlowMachine,
  type PayoutFlowInitArgs,
  type PayoutFlowStateV1,
  type PayoutFlowStateV2,
} from "../src/generated/payout-flow.ts";
import { tsBaselinePayoutFlow } from "../ts-baseline/payout-flow.ts";

const SCENARIO_START = 1_000_000;
const DAY_MS = 86_400_000;

function tmpDb(prefix: string): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, dbPath: path.join(dir, "payout.sqlite") };
}

interface ObservedStep {
  readonly label: string;
  readonly stateTag: string;
  readonly sends: readonly string[];
  readonly emits: readonly string[];
}

async function runParityScenario<S extends StateTag>(
  machine: MachineDefinition<S, PayoutFlowInitArgs, any, any>,
  fn: (ctx: {
    advance: (ms: number) => void;
    runner: ReturnType<typeof createRunner<S, PayoutFlowInitArgs, any, any>>;
    setSendHandler: (h: (c: OutboxClaim) => Promise<SendReply>) => void;
    record: (label: string) => void;
  }) => Promise<void>,
): Promise<ObservedStep[]> {
  let now = SCENARIO_START;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "parity-boot", nowMs: () => now });
  let sendHandler: (c: OutboxClaim) => Promise<SendReply> = async () => ({ tag: "TimedOut" });
  let emits: string[] = [];
  let sends: string[] = [];
  const trace: ObservedStep[] = [];

  const runner = createRunner(machine, store, {
    execEmit(cmd) {
      emits.push(`${cmd.kind}:${JSON.stringify(cmd.payload)}`);
    },
    async execSend(claim) {
      sends.push(`${claim.kind}:${claim.readonly ? "ro" : "rw"}`);
      return await sendHandler(claim);
    },
  });

  try {
    await fn({
      advance: (ms) => {
        now += ms;
      },
      runner,
      setSendHandler: (h) => {
        sendHandler = h;
      },
      record(label) {
        trace.push({
          label,
          stateTag: runner.getState("p1")?.state.tag ?? "MISSING",
          sends: [...sends].sort(),
          emits: [...emits],
        });
        sends = [];
        emits = [];
      },
    });
  } finally {
    store.close();
  }
  return trace;
}

describe("Experiment 2: PayoutFlow torture tests & TS-vs-Gamma parity", () => {
  it("Torture Test A: v1->v2 upgrade mid-Checking (Budget done) + crash + duplicate Compliance reply right before original 30s deadline", async () => {
    const { dir, dbPath } = tmpDb("gamma-exp2-torture-a-");
    const t0 = 1_000_000;
    let now = t0;

    try {
      // Seed real SQLite file with a suspended v1::Checking row AFTER Budget finished (`budget: None`),
      // Compliance still in flight (`attempt_id = 2, claim_gen = 1, boot_id = 'boot-v1'`),
      // original 30s CheckTimedOut deadline (`t0 + 30_000`), and an early deferred Approve buffered!
      const store1 = new SqliteGammaStore({ dbPath, bootId: "boot-v1", nowMs: () => now });
      const v1State: PayoutFlowStateV1 = {
        tag: "Checking",
        value: {
          budget: NONE,
          compliance: some({ checkId: "req-a:compliance" }),
        },
      };
      store1.withTransaction(() => {
        store1.db
          .prepare(
            `INSERT INTO envelopes (id, schema_ver, ver, next_attempt_id, context_json, state_json, is_terminal)
             VALUES (?, 1, 2, 3, ?, ?, 0)`,
          )
          .run("req-a", JSON.stringify({ req: "req-a", amount: 500 }), JSON.stringify(v1State));
        store1.db
          .prepare(
            `INSERT INTO outbox (instance_id, attempt_id, claim_gen, status, kind, payload_json, readonly, timeout_ms, safe_until_ms, boot_id, lease_until_ms)
             VALUES (?, 2, 1, 'Dispatched', 'Checks.run_compliance', ?, 0, 10000, NULL, 'boot-v1', ?)`,
          )
          .run("req-a", JSON.stringify({ req: "req-a", amount: 500 }), t0 + 60_000);
        store1.db
          .prepare(`INSERT INTO timers (instance_id, name, due_at_ms, status) VALUES (?, 'CheckTimedOut', ?, 'Active')`)
          .run("req-a", t0 + 30_000);
        store1.db
          .prepare(`INSERT INTO deferred_inbox (instance_id, event_json) VALUES (?, ?)`)
          .run(
            "req-a",
            JSON.stringify({
              kind: "Approve",
              payload: { who: "miguel", sig: "sig:req-a:miguel", epoch: 1 },
            }),
          );
      });
      store1.close();

      // Deploy v2 on boot-2 right at t0 + 29_900 (100ms before original 30s deadline!)
      now = t0 + 29_900;
      const store2 = new SqliteGammaStore({ dbPath, bootId: "boot-v2", nowMs: () => now });
      let bankCalls = 0;
      const runner2 = createRunner(payoutFlowMachine, store2, {
        execEmit: () => {},
        async execSend(claim) {
          if (claim.kind === "Bank.bank_payout") {
            bankCalls += 1;
            return { tag: "Paid", value: "rcpt-a-1" };
          }
          throw new Error(`Unexpected send: ${claim.kind}`);
        },
      });

      try {
        // Original v1 Compliance::Pass reply arrives TWICE right around the original 30s deadline
        const first = runner2.dispatch("req-a", {
          kind: "Checks.run_compliance::Pass",
          attemptId: 2,
          claimGen: 1,
        });
        assert.equal(first.accepted, true);
        assert.equal(first.duplicate, false);
        // Because Budget was preserved as `None`, Compliance::Pass entered WaitingApproval AND
        // immediately replayed the deferred Approve -> verified ApprovalToken -> Paying(PaymentV2)!
        assert.equal(first.state.tag, "Paying");
        if (first.state.tag === "Paying") {
          assert.equal(first.state.value.key, "payout:req-a");
          assert.equal(first.state.value.token.approver, "miguel");
        }

        // Second duplicate delivery of the exact same old Compliance::Pass reply is fenced off
        const second = runner2.dispatch("req-a", {
          kind: "Checks.run_compliance::Pass",
          attemptId: 2,
          claimGen: 1,
        });
        assert.equal(second.accepted, false);
        assert.equal(second.duplicate, true);

        // Advance past original t0 + 30_000: CheckTimedOut was cancelled on entering WaitingApproval/Paying
        now = t0 + 31_000;
        await runner2.pumpUntilQuiescent("req-a");
        const final = runner2.getState("req-a");
        assert.equal(final?.schemaVer, 2);
        assert.deepEqual(final?.state, { tag: "Paid", value: "rcpt-a-1" });
        assert.equal(bankCalls, 1);
      } finally {
        store2.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Torture Test A2: v1->v2 upgrade preserves original 30s deadline (never reset) and cancels ONLY hanging Compliance", async () => {
    const { dir, dbPath } = tmpDb("gamma-exp2-torture-a2-");
    const t0 = 2_000_000;
    let now = t0;

    try {
      const store1 = new SqliteGammaStore({ dbPath, bootId: "boot-v1", nowMs: () => now });
      const v1State: PayoutFlowStateV1 = {
        tag: "Checking",
        value: { budget: NONE, compliance: some({ checkId: "req-a2:compliance" }) },
      };
      store1.withTransaction(() => {
        store1.db
          .prepare(
            `INSERT INTO envelopes (id, schema_ver, ver, next_attempt_id, context_json, state_json, is_terminal)
             VALUES (?, 1, 2, 3, ?, ?, 0)`,
          )
          .run("req-a2", JSON.stringify({ req: "req-a2", amount: 250 }), JSON.stringify(v1State));
        store1.db
          .prepare(`INSERT INTO timers (instance_id, name, due_at_ms, status) VALUES (?, 'CheckTimedOut', ?, 'Active')`)
          .run("req-a2", t0 + 30_000);
      });
      store1.close();

      // Restart on v2 at t0 + 30_000 -> original deadline fires immediately!
      now = t0 + 30_000;
      const store2 = new SqliteGammaStore({ dbPath, bootId: "boot-v2", nowMs: () => now });
      const sentOps: string[] = [];
      const runner2 = createRunner(payoutFlowMachine, store2, {
        execEmit: () => {},
        async execSend(claim) {
          sentOps.push(claim.kind);
          if (claim.kind === "Checks.cancel_compliance") return { tag: "Drained" };
          throw new Error(`Unexpected send: ${claim.kind}`);
        },
      });

      try {
        assert.deepEqual(runner2.wake("req-a2"), { kind: "RunnableNow", reason: "due_timer:CheckTimedOut" });
        await runner2.pumpUntilQuiescent("req-a2");
        assert.deepEqual(sentOps, ["Checks.cancel_compliance"]);
        assert.deepEqual(runner2.getState("req-a2")?.state, { tag: "Rejected", value: "checks_timed_out" });
      } finally {
        store2.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Torture Test B: 8-day outage past 7-day bank key retention -> NeedsReconciliation with ZERO second payout", async () => {
    const { dir, dbPath } = tmpDb("gamma-exp2-torture-b-");
    const t0 = 5_000_000;
    let now = t0;

    // Mock bank with explicit 7-day idempotency-key retention window
    const bankLedger = new Map<string, { committedAt: number; receipt: string }>();
    let bankPayoutCalls = 0;
    let bankLookupCalls = 0;

    try {
      // Boot 1: complete checks, approve (mints safe_until = now + 6d), claim bank_payout,
      // bank executes payout #1, and host CRASHES before committing reply to SQLite!
      const store1 = new SqliteGammaStore({ dbPath, bootId: "boot-1", nowMs: () => now });
      const runner1 = createRunner(payoutFlowMachine, store1, {
        execEmit: () => {},
        async execSend(claim) {
          if (claim.kind === "Checks.run_budget" || claim.kind === "Checks.run_compliance") {
            return { tag: "Pass" };
          }
          throw new Error(`Unexpected send in boot-1: ${claim.kind}`);
        },
      });

      runner1.create("req-b", { req: "req-b", amount: 1200 });
      await runner1.pumpUntilQuiescent("req-b");
      assert.equal(runner1.getState("req-b")?.state.tag, "WaitingApproval");

      const apr = runner1.dispatch("req-b", {
        kind: "Approve",
        payload: { who: "miguel", sig: "sig:req-b:miguel", epoch: 1 },
        eventId: "apr-b-1",
      });
      assert.equal(apr.state.tag, "Paying");

      // Claim Bank.bank_payout on boot-1 -> bank commits payout #1 -> crash before dispatch(Paid)!
      const claims = store1.claimPendingOutbox("req-b", now);
      assert.equal(claims.length, 1);
      assert.equal(claims[0]!.kind, "Bank.bank_payout");
      const key = (claims[0]!.payload as { key: string }).key;
      bankPayoutCalls += 1;
      bankLedger.set(key, { committedAt: now, receipt: "rcpt-b-1" });
      store1.close(); // simulate crash before recording reply!

      // 8 DAYS PASS (> 7d bank retention window, > 6d safe_until!)
      now += 8 * DAY_MS;

      const store2 = new SqliteGammaStore({ dbPath, bootId: "boot-2", nowMs: () => now });
      const runner2 = createRunner(payoutFlowMachine, store2, {
        execEmit: () => {},
        async execSend(claim) {
          if (claim.kind === "Bank.bank_lookup") {
            bankLookupCalls += 1;
            const lookupKey = (claim.payload as { key: string }).key;
            const entry = bankLedger.get(lookupKey);
            // Bank prunes idempotency keys after 7 days -> returns NotFound on day 8!
            if (entry && now - entry.committedAt <= 7 * DAY_MS) {
              return { tag: "Found", value: entry.receipt };
            }
            return { tag: "NotFound" };
          }
          if (claim.kind === "Bank.bank_payout") {
            bankPayoutCalls += 1;
            return { tag: "Paid", value: "DOUBLE-PAY-BUG" };
          }
          throw new Error(`Unexpected send in boot-2: ${claim.kind}`);
        },
      });

      try {
        // boot-2 detects boot-1's abandoned Dispatched payout -> UncertainCrash -> Reconciling
        // -> bank_lookup returns NotFound -> now >= safe_until -> NeedsReconciliation!
        await runner2.pumpUntilQuiescent("req-b");
        const final = runner2.getState("req-b")?.state as PayoutFlowStateV2;
        assert.deepEqual(final, { tag: "NeedsReconciliation", value: "payout:req-b" });
        assert.equal(bankLookupCalls, 1, "must probe bank via readonly bank_lookup first");
        assert.equal(bankPayoutCalls, 1, "MUST NEVER send a second bank_payout after 8-day outage!");
      } finally {
        store2.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Fail-fast parallel Checking: Budget::Fail immediately cancels hanging Compliance via Draining and fences late Pass", async () => {
    let now = 1_000_000;
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "ff-1", nowMs: () => now });

    let resolveCompliance!: (r: SendReply) => void;
    const compliancePromise = new Promise<SendReply>((resolve) => {
      resolveCompliance = resolve;
    });
    const sent: string[] = [];

    const runner = createRunner(payoutFlowMachine, store, {
      execEmit: () => {},
      async execSend(claim) {
        sent.push(claim.kind);
        if (claim.kind === "Checks.run_budget") {
          return { tag: "Fail", value: "insufficient_budget" };
        }
        if (claim.kind === "Checks.run_compliance") {
          return await compliancePromise;
        }
        if (claim.kind === "Checks.cancel_compliance") {
          // Simulate late Compliance::Pass racing cancellation!
          resolveCompliance({ tag: "Pass" });
          return { tag: "Drained" };
        }
        throw new Error(`Unexpected send: ${claim.kind}`);
      },
    });

    try {
      runner.create("p-ff", { req: "p-ff", amount: 900 });
      // Start pumping both parallel checks (run_budget resolves immediately while run_compliance hangs)
      const pump1 = runner.pump("p-ff");
      // Wait a microtask for run_budget::Fail to commit Draining + Pending cancel_compliance
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(runner.getState("p-ff")?.state.tag, "Draining");
      // Pump cancel_compliance immediately without waiting for 30s timeout!
      await runner.pump("p-ff");
      await pump1;

      assert.deepEqual(runner.getState("p-ff")?.state, { tag: "Rejected", value: "insufficient_budget" });
      assert.ok(sent.includes("Checks.run_budget"));
      assert.ok(sent.includes("Checks.run_compliance"));
      assert.ok(sent.includes("Checks.cancel_compliance"));
    } finally {
      store.close();
    }
  });

  it("Stops after five payout attempts even when every lookup returns NotFound", async () => {
    const calls: string[] = [];
    await runParityScenario(payoutFlowMachine, async ({ runner, setSendHandler, advance }) => {
      setSendHandler(async ({ kind }) => {
        if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
        calls.push(kind);
        if (kind === "Bank.bank_payout") return { tag: "TimedOut" };
        if (kind === "Bank.bank_lookup") return { tag: "NotFound" };
        throw new Error(`Unexpected send: ${kind}`);
      });
      runner.create("p1", { req: "p1", amount: 100 });
      runner.dispatch("p1", { kind: "Approve", payload: { who: "bob", sig: "sig:p1:bob", epoch: 1 } });
      // Allow time for a sixth attempt. Count actual bank calls independently of the stored counter.
      for (let i = 0; i < 6; i++) {
        await runner.pumpUntilQuiescent("p1");
        advance(5_000);
      }
      assert.deepEqual(calls, Array(5).fill(["Bank.bank_payout", "Bank.bank_lookup"]).flat());
      assert.deepEqual(runner.getState("p1")?.state, { tag: "NeedsReconciliation", value: "payout:p1" });
    });
  });

  it("Reuses the original payout key, amount and deadline across lookup and retry", async () => {
    const calls: Array<[string, unknown, number | null]> = [];
    await runParityScenario(payoutFlowMachine, async ({ runner, setSendHandler, advance }) => {
      let payouts = 0;
      setSendHandler(async ({ kind, payload, safeUntilMs }) => {
        if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
        const { key, amount } = payload as { key: string; amount?: number };
        calls.push([kind, { key, amount }, safeUntilMs]);
        if (kind === "Bank.bank_lookup") return { tag: "NotFound" };
        if (kind !== "Bank.bank_payout") throw new Error(`Unexpected send: ${kind}`);
        return ++payouts === 1 ? { tag: "TimedOut" } : { tag: "Paid", value: "receipt" };
      });
      runner.create("p1", { req: "p1", amount: 310 });
      runner.dispatch("p1", { kind: "Approve", payload: { who: "bob", sig: "sig:p1:bob", epoch: 1 } });
      await runner.pumpUntilQuiescent("p1");
      advance(5_000);
      await runner.pumpUntilQuiescent("p1");
      const deadline = SCENARIO_START + 6 * DAY_MS;
      assert.deepEqual(calls, [
        ["Bank.bank_payout", { key: "payout:p1", amount: 310 }, deadline],
        ["Bank.bank_lookup", { key: "payout:p1", amount: undefined }, null],
        ["Bank.bank_payout", { key: "payout:p1", amount: 310 }, deadline],
      ]);
      assert.deepEqual(runner.getState("p1")?.state, { tag: "Paid", value: "receipt" });
    });
  });

  it("Replays invalid then valid early approvals in FIFO order and pays once", async () => {
    const approvals: string[] = [];
    const payouts: unknown[] = [];
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "fifo", nowMs: () => 1_000_000 });
    const runner = createRunner(payoutFlowMachine, store, {
      execEmit({ payload }) {
        const { event } = payload as { event: string };
        if (event.startsWith("approval_")) approvals.push(event);
      },
      async execSend({ kind, payload }) {
        if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
        if (kind !== "Bank.bank_payout") throw new Error(`Unexpected send: ${kind}`);
        payouts.push(payload);
        return { tag: "Paid", value: "receipt" };
      },
    });
    try {
      runner.create("p1", { req: "p1", amount: 120 });
      for (const [who, sig] of [["alice", "invalid"], ["bob", "sig:p1:bob"]] as const) {
        const result = runner.dispatch("p1", { kind: "Approve", eventId: who, payload: { who, sig, epoch: 1 } });
        assert.equal(result.deferred, true);
      }
      await runner.pumpUntilQuiescent("p1");
      assert.deepEqual(approvals, ["approval_invalid", "approval_accepted"]);
      assert.deepEqual(payouts, [{ token: { req: "p1", approver: "bob", epoch: 1 }, amount: 120, key: "payout:p1" }]);
      assert.deepEqual(runner.getState("p1")?.state, { tag: "Paid", value: "receipt" });
    } finally {
      store.close();
    }
  });

  it("Exact behavioral parity: ts-baseline vs compiled payout.gamma match across 4 full scenarios", async () => {
    const scenarios: Array<{
      name: string;
      run: Parameters<typeof runParityScenario>[1];
    }> = [
      {
        name: "happy path + early deferred Approve + invalid then valid approval",
        run: async ({ runner, setSendHandler, record }) => {
          setSendHandler(async (c) => {
            if (c.kind === "Checks.run_budget" || c.kind === "Checks.run_compliance") return { tag: "Pass" };
            if (c.kind === "Bank.bank_payout") return { tag: "Paid", value: "rcpt-1" };
            return { tag: "TimedOut" };
          });
          runner.create("p1", { req: "p1", amount: 100 });
          record("create");
          // Early Approve with invalid sig -> buffered, then rejected on replay in WaitingApproval!
          runner.dispatch("p1", { kind: "Approve", payload: { who: "bob", sig: "bad-sig", epoch: 1 }, eventId: "a-bad" });
          record("defer-bad-approve");
          await runner.pumpUntilQuiescent("p1");
          record("after-checks-bad-replay");
          assert.equal(runner.getState("p1")?.state.tag, "WaitingApproval");
          // Valid Approve -> Paying -> Paid!
          runner.dispatch("p1", { kind: "Approve", payload: { who: "bob", sig: "sig:p1:bob", epoch: 1 }, eventId: "a-ok" });
          record("valid-approve");
          await runner.pumpUntilQuiescent("p1");
          record("paid");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "Paid", value: "rcpt-1" });
        },
      },
      {
        name: "fail-fast Budget::Fail -> Draining -> cancel_compliance -> Rejected",
        run: async ({ runner, setSendHandler, record }) => {
          setSendHandler(async (c) => {
            if (c.kind === "Checks.run_budget") return { tag: "Fail", value: "over_limit" };
            if (c.kind === "Checks.run_compliance") return { tag: "Pass" };
            if (c.kind === "Checks.cancel_compliance") return { tag: "Drained" };
            return { tag: "TimedOut" };
          });
          runner.create("p1", { req: "p1", amount: 100 });
          await runner.pumpUntilQuiescent("p1");
          record("rejected");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "Rejected", value: "over_limit" });
        },
      },
      {
        name: "Cancel mid-Checking with both checks live -> Draining -> both Drained -> Cancelled",
        run: async ({ runner, setSendHandler, record }) => {
          setSendHandler(async (c) => {
            if (c.kind === "Checks.cancel_budget" || c.kind === "Checks.cancel_compliance") return { tag: "Drained" };
            return { tag: "TimedOut" };
          });
          runner.create("p1", { req: "p1", amount: 100 });
          runner.dispatch("p1", { kind: "Cancel", eventId: "c-1" });
          record("draining");
          assert.equal(runner.getState("p1")?.state.tag, "Draining");
          await runner.pumpUntilQuiescent("p1");
          record("cancelled");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "Cancelled" });
        },
      },
      {
        name: "Bank timeout -> Reconciling -> RetryWait -> second attempt Paid",
        run: async ({ runner, advance, setSendHandler, record }) => {
          let payoutAttempt = 0;
          setSendHandler(async (c) => {
            if (c.kind === "Checks.run_budget" || c.kind === "Checks.run_compliance") return { tag: "Pass" };
            if (c.kind === "Bank.bank_payout") {
              payoutAttempt += 1;
              return payoutAttempt === 1 ? { tag: "TimedOut" } : { tag: "Paid", value: "rcpt-retry-2" };
            }
            if (c.kind === "Bank.bank_lookup") return { tag: "NotFound" };
            return { tag: "TimedOut" };
          });
          runner.create("p1", { req: "p1", amount: 100 });
          await runner.pumpUntilQuiescent("p1");
          runner.dispatch("p1", { kind: "Approve", payload: { who: "miguel", sig: "sig:p1:miguel", epoch: 1 } });
          await runner.pumpUntilQuiescent("p1");
          record("retry-wait");
          assert.equal(runner.getState("p1")?.state.tag, "RetryWait");
          advance(5_000);
          await runner.pumpUntilQuiescent("p1");
          record("paid-on-retry");
          assert.deepEqual(runner.getState("p1")?.state, { tag: "Paid", value: "rcpt-retry-2" });
        },
      },
    ];

    for (const sc of scenarios) {
      const tsTrace = await runParityScenario(tsBaselinePayoutFlow, sc.run);
      const gammaTrace = await runParityScenario(payoutFlowMachine, sc.run);
      assert.deepEqual(gammaTrace, tsTrace, `Trace parity mismatch in scenario "${sc.name}"`);
    }
  });
});
