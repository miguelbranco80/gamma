// Diagnostic for the proposed one-request/one-settlement contract. Run manually.
// The ledger outlives the provider's key cache. Nothing leaves this process.
import assert from "node:assert/strict";
import { createRunner, SqliteGammaStore, type MachineDefinition, type StateTag } from "@gamma/runtime";
import { payoutFlowMachine } from "../src/generated/payout-flow.ts";
import { tsBaselinePayoutFlow } from "../ts-baseline/payout-flow.ts";

const DAY = 86_400_000;
const cases = [
  { name: "same intent", req: "a", amount: 100, days: 0 },
  { name: "changed amount", req: "a", amount: 250, days: 0 },
  { name: "distinct request", req: "b", amount: 100, days: 0 },
  { name: "after retention", req: "a", amount: 100, days: 8 },
] as const;

type Request = { req: string; amount: number };
type Settlement = Request & { time: number; receipt: string };
type Policy = "key only" | "check parameters";

async function observe<S extends StateTag, Old extends StateTag, Ctx>(
  machine: MachineDefinition<S, Request, Old, Ctx>,
  policy: Policy,
  second: typeof cases[number],
) {
  let now = 1_000_000;
  const cache = new Map<string, Settlement>();
  const ledger: Settlement[] = [];
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "probe", nowMs: () => now });
  const runner = createRunner(machine, store, {
    execEmit() {},
    async execSend({ kind, payload }) {
      if (kind === "Checks.run_budget" || kind === "Checks.run_compliance") return { tag: "Pass" };
      if (kind !== "Bank.bank_payout") throw new Error(`Unexpected send ${kind}`);
      const { key, amount, token } = payload as { key: string; amount: number; token: { req: string } };
      const cached = cache.get(key);
      if (cached && now - cached.time < 7 * DAY) {
        if (policy === "check parameters" && (cached.amount !== amount || cached.req !== token.req)) {
          return { tag: "Fatal", value: "parameter_mismatch" };
        }
        return { tag: "Paid", value: cached.receipt };
      }
      const entry = { req: token.req, amount, time: now, receipt: `receipt-${ledger.length + 1}` };
      ledger.push(entry);
      cache.set(key, entry);
      return { tag: "Paid", value: entry.receipt };
    },
  });

  async function submit(id: string, { req, amount }: Request) {
    runner.create(id, { req, amount });
    runner.dispatch(id, {
      kind: "Approve", eventId: "ok-" + id,
      payload: { who: "ana", sig: "sig:" + req + ":ana", epoch: 1 },
    });
    await runner.pumpUntilQuiescent(id);
    const outcome = runner.getState(id)?.state;
    assert.ok(outcome && "value" in outcome && typeof outcome.value === "string");
    return { tag: outcome.tag, value: outcome.value };
  }

  try {
    const first = await submit("one", { req: "a", amount: 100 });
    assert.deepEqual(first, { tag: "Paid", value: "receipt-1" });
    now += second.days * DAY;
    const result = await submit("two", second);
    const receipt = ledger.find((entry) => entry.receipt === result.value);
    const wrongReceipt = result.tag === "Paid" && (receipt?.req !== second.req || receipt.amount !== second.amount);
    const duplicate = ledger.filter((entry) => entry.req === second.req).length > 1;
    return {
      outcome: result.tag + "/" + result.value,
      settlements: ledger.map((entry) => entry.req + "=" + entry.amount).join(", "),
      finding: duplicate ? "duplicate settlement" : wrongReceipt ? "wrong receipt" : "none observed",
    };
  } finally {
    store.close();
  }
}

for (const policy of ["key only", "check parameters"] as const) {
  for (const scenario of cases) {
    const gamma = await observe(payoutFlowMachine, policy, scenario);
    const ts = await observe(tsBaselinePayoutFlow, policy, scenario);
    console.log(JSON.stringify({ policy, scenario: scenario.name, gamma, ts }));
  }
}
