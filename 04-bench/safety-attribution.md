# Which changes would the checks actually stop?

13 December 2026 · Gamma `8bead6b` · local experiments in disposable copies. No change to the compiler, runtime, application or tests. All external services below are in-process fakes. There were no payments.

**14 December update.** The [new command predicates](../journal/2026-12-14-enforcing-the-subject.md) reject the changed amount in Gamma and on a stored outbox command. A provider can still change what it actually does after dispatch. The table below records the original baseline.

**15 December update.** The [paired runs](verification-results.md) show what the compiler and policies now catch. [SQLite reopens](delivery-audit/README.md#which-order-did-the-service-check) distinguish a wrong command from a wrong original order.

## The same mistake on both sides of the compiler

**A request for 100 passed compliance on 1 and reached the bank for 100. All 20 payout tests passed.** We reproduced this in two different ways. Each starts from the original program. These are deliberately introduced faults. The original implementation rejected 100 under this test policy.

The [proposed promise](../03-designs/payout-contract.md) is that both checks pass for the intent being paid. We chose a compliance service that passes amounts up to 50 and rejects larger ones. The number 50 belongs only to the test. The experiment needs two inputs for which this service would make different decisions.

| One change per run | Budget sees | Compliance sees | Bank sees | Final result | Existing payout tests |
|---|---:|---:|---:|---|---:|
| Original | 100 | 100 | No call | Rejected | 20/20 |
| Change only the amount in `send Checks.run_compliance` | 100 | 1 | 100 | Paid | 20/20 |
| Original Gamma, change only the SQLite outbox serializer | 100 | 1 | 100 | Paid | 20/20 |

For a request of 40, all three paid 40. Only the original checked 40. An observer looking solely at outcomes would miss that discrepancy. A blanket rejection would also fail this control.

All three passed strict TypeScript. The two Gamma sources passed `gamma check` and generated **byte-identical** `PayoutFlow.tla` with the same source name. The generated model records which operation is outstanding and omits its amount. Its contract cannot distinguish these executions. The adapter edit is entirely outside the input to the exporter. Both implementations share the adapter. Agreement between them can survive a common error.

### Reproduce the result

Use three disposable copies of the repository at `8bead6b`. Follow [the payout prerequisites](exp2-payout/README.md) in each. Leave the first untouched. In the second, change only the second argument of `Checks.run_compliance` in [init](exp2-payout/payout.gamma#L132) from `amount` to `1`. In the third, change only [the expression stored as the outbox payload](../runtime/src/sqlite-store.ts#L238) from `JSON.stringify(cmd.payload ?? null)` to the following.

```ts
JSON.stringify(cmd.kind === "Checks.run_compliance"
  ? { ...Object(cmd.payload), amount: 1 }
  : cmd.payload ?? null)
```

From each copy's root with the release compiler built, dependencies linked and `tools/tla2tools.jar` available, run the following. The last command is an independent observation in addition to the 20 tests.

```sh
cd 04-bench/exp2-payout
../../node_modules/.bin/gamma check payout.gamma
../../node_modules/.bin/gamma build payout.gamma src/generated/payout-flow.ts
../../node_modules/.bin/gamma tla payout.gamma src/generated/tla
../../node_modules/.bin/tsc --noEmit -p tsconfig.json
node --test tests/torture-and-parity.test.ts tests/language-mutants.test.ts tests/verify-tla.test.ts
node --input-type=module <<'JS'
import { createRunner, SqliteGammaStore } from "@gamma/runtime"
import { payoutFlowMachine } from "./src/generated/payout-flow.ts"

for (const amount of [100, 40]) {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "check", nowMs: () => 1000 })
  const r = createRunner(payoutFlowMachine, store, {
    execEmit() {},
    async execSend({ kind, payload }) {
      console.log(kind, payload)
      if (kind === "Checks.run_budget") return { tag: "Pass" }
      if (kind === "Checks.run_compliance")
        return payload.amount <= 50 ? { tag: "Pass" } : { tag: "Fail", value: "over limit" }
      if (kind === "Bank.bank_payout") return { tag: "Paid", value: "receipt" }
      if (kind.startsWith("Checks.cancel_")) return { tag: "Drained" }
      throw new Error(kind)
    }
  })
  r.create("a", { req: "r", amount })
  r.dispatch("a", { kind: "Approve", payload: { who: "u", sig: "sig:r:u", epoch: 1 } })
  await r.pumpUntilQuiescent("a")
  console.log(amount, r.getState("a")?.state)
  store.close()
}
JS
```

Node 24.3.0, TypeScript 7.0.2, JDK 21.0.8. The 20 comprise six [language tests](exp2-payout/tests/language-mutants.test.ts), eight [runtime and parity tests](exp2-payout/tests/torture-and-parity.test.ts) and six [model and trace tests](exp2-payout/tests/verify-tla.test.ts). This count refers to Experiment 2 only.

## Which nearby mistakes did get caught?

The [original P4 test](exp2-payout/tests/language-mutants.test.ts#L178) loses the running compliance job on budget failure. Gamma rejects the edit with `E0204` while the exhaustive TypeScript reducer compiles. We reproduced the result. Two nearby changes separate tracking an existing obligation from establishing that one exists.

1. Keep both sends and both handle constructors. Change only `compliance: Some(ch)` to `compliance: None` in the initial `Checking` state. Gamma rejects dropping `ch` with `E0204`.
2. Also remove the line constructing `ch`. Both sends remain. Gamma accepts. Hold the compliance reply, pass budget and queue a valid early approval. With a fake bank returning `Paid`, the changed program paid before compliance replied and stayed paid after its failure. The original stayed in `Checking` and then rejected without a bank call. The [budget success branch](exp2-payout/payout.gamma#L145) interprets an empty slot as evidence of success.

For retries, start at 1,000 ms with 100 and the same approval. Both checks pass. Every bank call times out, every lookup returns `NotFound`. Pump to quiescence and advance by 5,000 ms at each `RetryWait`. Count calls at the adapter. Each row below restarts from the original. The last column counts failures in the **eight** runtime and parity tests, after rebuilding. These rows do not claim a rerun of all 20 tests.

| Change | Observation | TLC distinct states | Runtime tests failing |
|---|---|---:|---:|
| Original | Five calls for 100 | 50 | 0 |
| Remove compliance tracking as in step 2, on the held-reply schedule above | Paid too early | 35 | 2 |
| [Retry](exp2-payout/payout.gamma#L367) with `amount + 0` | Five calls for 100 | 50 | 0 |
| Retry with `amount + 1` | 100 then four calls for 101 | 50 | 1 |
| Retry with `amount - amount` | 100 then four calls for 0 | 50 | 1 |
| Duplicate just the retry send | Nine calls and five lookups, still `NeedsReconciliation` | 50 | 3 |
| Add 1 only when serializing each bank payout | Five calls for 101 | Unchanged source | 2 |

All accepted source variants above passed strict TypeScript and TLC with the [benchmark's additional retry policy](exp2-payout/tests/verify-tla.test.ts#L61). The three arithmetic edits produced identical models to the original. Duplicating the send changed the text, but the [outbox model](https://github.com/miguelbranco80/gamma/blob/4f4accc2e45063cad01e0ab0263d3e153d555aba/compiler/src/codegen_tla.rs#L594) uses a set of operation names. Repeating a member leaves a set unchanged. Neither a state count nor a passing run establishes agreement about the number of calls. Counts here are attempts observed by a fake service, never evidence of repeated settlements.

Two other controls matter. The compiler rejected a literal retry amount of `0` with `E0109`. It accepted the computed zero above. With unedited source, the host rejected `0` at creation but admitted `1.5` and `Infinity` for a positive integer field. The adapter observed `1.5` and `null` respectively after JSON storage. These inputs came from JavaScript. Infinity cannot be written as a JSON number.

That observation describes the earlier build. Since `210f924`, the [admission control](automatic/integer-admission.test.mjs) rejects both values. It also takes 1 and 9,007,199,254,740,991 through a deferred approval and a reopened database to the bank adapter.

## How much did the TypeScript baseline matter?

In the [original P1 comparison](exp2-payout/tests/language-mutants.test.ts#L80), a hand-built approval record bypasses verification in TypeScript. Gamma rejects construction outside [the issuing module](exp2-payout/approval.gamma) with `E0503`. We tried the same edit with progressively stronger TypeScript checks, using the benchmark's strict options with Node types enabled.

| Temporary TypeScript change | Result |
|---|---|
| Original interface | P1 compiles |
| Add a private `unique symbol` property to the token type, set only by the issuer | Control compiles, P1 fails with `TS2741` |
| Keep the brand, replace only the first outbound token with a plain record | Compiles because [the generic payload is unknown](../runtime/src/types.ts#L44) |
| Also require the payload literal to satisfy a record with a branded token, numeric amount and string key | Control compiles, outbound plain record fails with `TS2741` |
| Under both checks, spread a valid token and replace its approver, or add 1 to the separately supplied amount | Both compile |

Gamma also rejected a cross-module `with` update to the token. This TypeScript probe measures compile-time behavior on specific edits. It did not implement an opaque library or test branding after serialization. P1 alone cannot establish the need for a new language.

## A proof with no workflow

Here is the complete small Dafny 4.11.0 comparison. The input deliberately includes an amount. [Today's approval token](exp2-payout/approval.gamma#L10) contains no amount. We are testing what a local proof could do given stronger input, without assuming that today's approval carries it.

```dafny
datatype Approval = Approval(request: int, amount: int)
datatype Command = Pay(request: int, amount: int)

method Prepare(a: Approval) returns (c: Command)
  requires a.amount > 0
  ensures c.amount > 0
  ensures c.request == a.request && c.amount == a.amount
{
  c := Pay(a.request, a.amount);
}
```

Save as `Prepare.dfy`. Run `dafny verify Prepare.dfy` and separately `dafny audit Prepare.dfy`. Compare the full contract with a second version omitting only the last `ensures`. In each, change just the arguments to `Pay`.

| Body | Positive output only | Also preserve request and amount |
|---|---|---|
| Original or add 0 to amount | Verified | Verified |
| Subtract amount from itself | Rejected | Rejected |
| Add 1 to amount | Verified | Rejected |
| Add 1 to request ID | Verified | Rejected |

All ten audits reported zero findings. Verification and audit were separate runs. The stronger postcondition rules out the local mix-up over mathematical integers. It assumes an authoritative input, and says nothing about how checks were requested or which bytes the adapter sent.

## Did the same pattern appear outside payout?

We reran the [Pi Writer verified-core study](https://github.com/miguelbranco80/sloppy-pi-proofs/tree/68a654d/03-experiments/02-writer-verified-core) in a disposable copy against [Pi `64dec65`](https://github.com/earendil-works/pi/tree/64dec65b9a2d38208a614a448ea8adebb03e4ca9). With `DAFNY_BIN` and `PI_ROOT` set, we ran `verify` and `audit` on `WriterCore.dfy` and the study's `proof-mutants.mjs`, `test-verified-writer.mjs` and `shell-mutants.mjs`. A fresh JS translation matched the tested artifact byte for byte.

- Dafny verified 34 checks, reported zero audit findings and rejected all seven planted defects inside the proved code.
- The unmodified implementation passed 369 fault scenarios and two focused integration cases. All four changes to the surrounding JavaScript left the proof green. Independent tests caught all four, including corrupt receipt conversion and a stranded queue.
- The [original incident](https://github.com/miguelbranco80/sloppy-pi-proofs/blob/68a654d/03-experiments/01-writer-group-commit/report.md) attributed a later storage failure to an earlier in-memory edit. Settling every caller once permits giving the error to the wrong caller. The promise has to say *which* caller.

The selected counterexamples and controls cannot estimate defect rates. The suites detected several faults and missed the two compliance edits. None of these runs compared the productivity of authors using different control-flow styles.
