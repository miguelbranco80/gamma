# One Writer serving two payouts

**Bounded experiment · 14 December 2026.** The [proposed application](../../03-designs/composition-and-embedding.md) is hand-lowered to [13 Rust rules](core.rs). This lab is isolated from the current Gamma compiler and runner. It tests a design choice. It cannot verify the lowering of the proposed source.

**Result.** Both decision implementations survived the interrupted payment. Both exposed a misattributed ledger entry until the adapter checked it against the ledger. The Rust graph stayed identical across [five releases](#five-scripted-releases).

## Run

From the repository root, with Rust 2021 edition support, Python 3.9+, JDK 21, the repository's local `tools/tla2tools.jar`, Z3, Lean 4.22.0 and Node 24 on PATH. Run `npm ci` at the root for the locked TypeScript compiler and Node declarations. Use absolute `TLC_JAR` or `LEAN` overrides if needed. The command builds and runs both the formal checks and the experiment in a fresh temporary directory and prints its location.

```sh
sh 04-bench/exp3-embedding/run.sh
```

Inspect `reference/Embedded.tla`, `reference/Embedded.cfg`, `reference/graph.dot` and the individual `tlc.log` files there. The three deliberately broken models must fail for the named reason. `graph` contains the independent Rust traversal in the form `oldA oldB head event caller newA newB nextHead effect`.

## The shared state matters

Each caller starts empty. Submit, authorize or cancel, then acknowledge a posting or lose the reply and recover through lookup. A confirmed posting suspends the task in Writer's queue. Either queued caller can initiate a flush while the Writer is idle. It takes both if available. The selected head determines receipt order. A single flush may also be outstanding while the other caller arrives. Only the head can become uncertain or finish. A watch retains the operation. Confirming the head transfers control to the remaining entry, if any.

For example, a batch ordered B then A takes this path. The last column is the command committed with each step.

```text
Queued  Queued  0  Flush     2  Writing  Writing  2  WriteBoth
Writing Writing 2  Confirm   2  Writing  Paid     1  Answer
Writing Paid    1  Uncertain 1  Watching Paid     1  Watch
Watching Paid   1  Confirm   1  Paid     Paid     0  Answer
```

[The exporter](model.py) reads the declarations. It emits guarded actions with simultaneous updates to the two tasks, Writer head and last input, caller and effect. It never reads the Rust graph to generate the model. [The policy](policy.tla.in) specifies the required choices against the actual `Next` relation, exclusive head ownership, exact peer updates and effects, and eventual closure of both calls. The Rust interpreter independently applies the declared rules and explores from the empty pair. The comparison extends its states with the last event and effect and compares actual TLC DOT nodes and edges, dropping only duplicate edges with identical endpoints.

| Check | Local result |
|---|---|
| Rust execution versus TLC | 155 states and 326 edges in both, zero symmetric differences |
| Remove Ack, leaving Lost enabled | TLC violated Admits |
| Drop the next owner after a partial confirmation | TLC violated Safe |
| Replace lookup with another payment on a lost reply | TLC violated Correct |

Weak fairness of `Next` suffices here because every enabled step advances a finite acyclic computation. It effectively assumes both submissions occur and a matching lookup or storage confirmation eventually arrives. There is no perpetual transport failure or stream of new customers. The finite state includes ownership slots and command kinds. It omits amounts, request IDs, real provider state, serialization, client responses, crash boundaries and version changes. Agreement can survive a shared mistake in the rule declarations.

## What the proofs cover

[Z3](fee.smt2) found no counterexample to positive net, conservation and exact rounding down for positive integer gross amounts through 2^53 − 1. Paying an extra cent admitted a witness. This checks a mathematical definition. The host still has to decode and calculate exactly.

[Lean](Writer.lean) checked three statements about any ordered list of caller entries. Successful receipt processing consumes exactly its original head and preserves the suffix. An unmatched receipt retains the entire list. Lowering a list to a cursor with a separate head and stepping it preserves the emitted entry and residual cursor. The proof audit reported only `propext` for each theorem. The script checks that output.

These statements require a reliable association between receipt and operation. If two callers shared both the same operation and posting IDs, the theorem would still hold while the wrong caller could get credit. No proof connects this small Lean definition to the Rust implementation, storage adapter or generated TLA+. These are local checks, with no CI gate installed.

## What the TypeScript application actually runs

[The host](host.ts) executes a lookup in the finite Rust transition table inside a SQLite transaction. The control is an independently handwritten [TypeScript decision function](decisions.ts) with the same interface and the same store. Both accept only one order per authenticated slot. A real service needs a registry keyed by customer and request, an authenticated worker and a recovery loop. The test driver supplies authorization, pumps commands and controls delivery. These are callable TypeScript methods, without an HTTP server or generated bindings.

```ts
const ticket = service.submit(1, { id: "same", gross: 10001, payee: "Ann", currency: "CHF" })
ticket.status(1)                       // { status: "Pending" }
service.resume(1, "same").status(2)    // read without starting work
```

The standalone graph has 81 control states and 170 enabled transitions. We compared the two decision functions for all 81 × 9 inputs × 2 caller choices, including disabled inputs. All 1,458 matched. The larger TLC graph distinguishes the last input and effect. Neither result shows that the TypeScript embedding stores the right arguments.

[The replay](trial.ts) observes command rows, [fake recipients](providers.ts) in a separate SQLite file, actual call counts and both client versions. It injects a rollback before selected commits and retries, checks conflicting intent, swapped and stale confirmations and tries cancellation before and after authorization. The outbox is an append-only command log in this experiment. The fake storage accepts an ordered batch, records a prefix, then resumes that same batch on request.

| Replay | Rust table in TypeScript | Handwritten TypeScript |
|---|---|---|
| 2 batch orders × 4 bank reply loss masks × 3 stored prefixes × 3 reopen pairs | 72 passed | 72 passed |
| Cancel A before authorization and finish B alone | Passed | Passed |
| Two abrupt worker exits in one history, upgrade and retry | Passed | Passed |

The prefixes are zero, one or both entries committed. With both committed we withhold the second receipt. We reopen schema 1 as 1 or 2 and schema 2 as 2. The upgrade replaces two flat task fields and a head with an array and cursor. Both client projections remain available in both schemas. Schema version and client version are independent.

In the process test a child exits after posting A and before committing its acknowledgment. The next process finds A still sent, loses the reply, pays B, recovers A by lookup and submits B then A. It exits after recording B's confirmation. A third process upgrades and retries A. The original client gets exactly Pending. The newer client sees Posted with A's bank receipt. Replaying B's receipt cannot complete A. Finishing the original batch gives both callers their own receipts. Two bank calls and one batch were observed. Process exit leaves the OS and storage running.

## What still breaks outside the model

[Fault injection](faults.py) recompiles disposable copies. All eight bad edits per arm built. Each failed its designated assertion on the same partial-write trace. Adding zero to the net amount passed both. Nothing in the seven shared faults changes a Rust rule.

| Edit | First witness for both arms |
|---|---|
| On Lost, request Pay again instead of Lookup | No lookup command |
| Add a cent during SQLite encoding | Stored payment log |
| Add a cent only after reading the command | Actual bank calls |
| Reverse the two saved ledger entries | Stored batch |
| Advance to the other caller on upgrade | Restored head |
| Skip matching the posting when accepting a receipt | Correct operation with wrong posting accepted |
| Return Posted to the old client | Exact legacy response |
| Supply B's entry ID under A's otherwise valid receipt fields | New client receives a misattributed entry |

The last error passes the local correlation test. A truthful association between an entry and the receipt envelope is a separate obligation. Only the external expectation caught it. These are detections by a test suite. A running deployment with that bug could still emit the wrong answer.

[The admission probe](admission.ts) adds a third database for the existing business application. Committing its submitted flag first and restarting leaves a submitted order without a ticket. Committing the task first can leave a bank posting beside a draft. In the control the business application commits the order and an outbox row together. Delivery is interrupted twice, once before sending and once after payment but before retiring the row. Redelivery with the original scope rejoins one task with one bank call. Both decision implementations give all three outcomes. The example depends on durable retries, a stable scoped ID, preserved request contents and retention across restarts.

These tests do not explore all host schedules, simultaneous database writers, production authentication, an uncooperative provider, or a failed disk. Host and control share the database code. Matching results say nothing about an advantage for a new language over a library on those paths.

## Five scripted releases

[Build the cumulative edits](releases.py) and [inspect the independent client](release-test.ts.in) with the same run command above. The script leaves the sources and a `changes.diff` in each release directory. Each release builds the table and strict TypeScript. Each process compares both decision functions. All five serialized Rust graphs were byte-identical.

| Release | Change | Changed lines including additions and deletions |
|---|---|---|
| R1 | Start the live batch on the flat storage schema | Baseline |
| R2 | Extract selection of the next Writer head | 16 Rust, 7 TypeScript |
| R3 | Activate the existing cursor migration | 2 shared adapter |
| R4 | Verify the entry against the ledger by operation before forwarding confirmation | 2 shared adapter |
| R5 | Bind an optional reference to the order, preserve its spaces in the new Paid response, keep it out of bank arguments | 10 shared host |

We started a new database for every nondecreasing pair of releases and every input scenario. One process runs through a lost bank acknowledgment, shared batch, first confirmation and uncertain suffix. A second process opens the database, retries the original submission, checks both clients and delivers the outstanding receipt. The R5 start also tests a conflicting reference. Both arms preserved the original client response and bank arguments in all 15 healthy pairs each.

The other 15 pairs per arm deliberately supply B's entry under A's valid operation and posting. All six pairs ending before R4 exposed the wrong entry. All nine ending at R4 or later rejected it, retained the pending ticket and completed with the right receipt. The test **requires** the old failure as a counterexample. Passing the script includes reproducing that failure.

The added check reads an independent authoritative row in the fake provider. It relies on immutable entries and a reliable association with the operation. A production provider might offer signed evidence or an independent read. If the adapter can invent both copies, agreement proves little. The R4 adapter can still be bypassed by calling the underlying worker directly. The release variants are temporary experiments, leaving the original vulnerable control available.

The last three changes all live in the shared host. R3 activates migration support already written at baseline. R5's reference is absent from the decision model. A change in client correctness can therefore make no difference to any graph check. This is a scripted comparison of edit location and observable behavior. It does not repeat the [agent editing pilot](../agent-maintenance.md), measure reviewer time, or establish a maintenance winner. The rules are hand-authored Rust, so the R2 line counts cannot estimate the cost of writing Gamma.

As a separate control, the unchanged [current payout](../exp2-payout/README.md) passed its TypeScript check, 14 tests and 6 TLC and trace checks locally. Those tests run a different application with the existing compiler and runner. They do not exercise this shared Writer.

```sh
npm run build:compiler
npm --workspace gamma-exp2-payout run check:ts
npm --workspace gamma-exp2-payout test
npm --workspace gamma-exp2-payout run verify:tla
```
