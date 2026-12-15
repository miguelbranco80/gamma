# Two payments and one Writer

[The payout task](payout.gamma) and [Writer](writer.gamma) are standalone Gamma programs. Both import [the same local call](protocol.gamma). The executable fee, recovery decisions and reply routing come from the compiler and SQLite runtime. [The earlier comparison](../exp3-embedding/README.md) remains an independent implementation.

[One owner policy](payout.policy) requires a grant before posting, a positive posting or lookup before the recorded reply and a reachable prefix for each route. The same file checks the published status in both releases. While waiting for a receipt, `v1` says `Pending` and `v2` says `Posted`. Once the ledger responds, both must say `Paid`. [Changing only the older view](../policy.test.mjs) breaks the rule. The model tracks the variant returned at the last step. [Observation tests](../observations.test.mjs) also compare the actual receipt and entry fields for two concrete orders.

[Check both deployments](../../compiler/README.md#checking-a-task-and-a-worker-together) against [the same recipient](recipient.tla.in). Add `--independent --require SameBatch` to the composition command to exercise two stores submitting entries with the same local batch number.

## Run from the repository root

Use Node 24, npm and Rust. For model checking, supply a JDK and `tools/tla2tools.jar` or an absolute `TLC_JAR`.

```bash
npm ci
npm run build:compiler
npm --workspace gamma-exp4-payments run check:ts
npm --workspace gamma-exp4-payments test
npx gamma explain 04-bench/exp4-payments/payout.gamma Posting
npx gamma verify 04-bench/exp4-payments/payout.gamma --policy 04-bench/exp4-payments/payout.policy
npx gamma verify 04-bench/exp4-payments/payout-v2.gamma --policy 04-bench/exp4-payments/payout.policy
npx gamma verify 04-bench/exp4-payments/writer.gamma
```

Both workspace commands build fresh TypeScript bindings in `generated/`. No external service or bank account is used.

## Call from TypeScript

If you only need a calculation, import the checked helper directly. Calls validate arguments and results at runtime. They do not submit an order.

```ts
import { payment } from "./generated/payout.ts";
const order = payment("preview-1", "Ann", "CHF", 10001);
// order.fee is 100 and order.net is 9901
```

For durable work, open the compiled service and use its ticket API.

```ts
import { openPayout } from "./generated/payout.ts";
import { writerProgram } from "./generated/writer.ts";

const service = openPayout({ db, externals, verify, writer: writerProgram });
service.start();
const payouts = service.for(authenticatedCustomer);
const ticket = payouts.submit("same", { payee: "Ann", currency: "CHF", gross: 10001 });
const first = ticket.status("v1");
const current = payouts.resume("same").status("v2");
// At application shutdown
await service.close();
```

The host supplies a private database path, the [typed adapters and evidence verifier](providers.ts) and the authenticated customer. `start()` drives recovery in the background. Closing the service leaves accepted work on disk. Keep one owner per database. Run `node --test 04-bench/exp4-payments/service.test.ts` after generating the bindings for a complete [example](service.test.ts) that also checks cancellation, scoped IDs, conflicts, withheld fields, error handling and restart.

### What happens when an adapter gets a type wrong?

[These tests](boundary.test.ts) run against the compiled service. A numeric permit leaves cancellation open. A numeric posting ID after a successful debit leaves the old claim recoverable. On restart the service looks up the posting under the same operation, records it and pays once. A compiled helper that produces zero net cents fails before accepting the request. An invalid pending command or old saved frame blocks upgrade. The runtime checks declared types. A plausible but unrelated string still needs an independent check.

The [adapters](providers.ts) use [`checkedSend`](../../runtime/README.md#checking-a-providers-claim) on approval, posting and lookup. Before transport, the saved order must agree with the caller's operation and the independent order table. The sample permit is just a deterministic name. Before exposing a posting, the service compares it and the complete order with the bank's record. [A process test](process.test.ts) returns B's real posting for A on both the initial reply and a recovery lookup. A remains pending with no visible reference while B can see its own posting. A clean lookup across an upgrade finishes both with two bank calls, two lookups and one batch.

These checks trust the configured adapters and authoritative tables. Replacing the entire adapter or altering authoritative records bypasses them. A real integration needs authenticated evidence for the same order. A failed check cannot undo an external write.

## Run Gamma as the main program

From the repository root after building the compiler, start the worker and paste one command at a time. The demo [adapters](adapters.ts) expect two predefined orders, A paying Ann and B paying Bob, both with ID `same` and gross 10,001 CHF cents.

```bash
cd 04-bench/exp4-payments
../../compiler/bin/gamma run payout.gamma --writer writer.gamma --db demo.sqlite --adapters adapters.ts
```

```json
{"op":"submit","scope":"A","id":"same","args":{"payee":"Ann","currency":"CHF","gross":10001}}
{"op":"status","scope":"A","id":"same","view":"v2"}
```

Repeat the status line until `Paid`. Send EOF and run the same command to reopen the saved ticket. `--manual` turns off background work for reproducible steps. The [process tests](process.test.ts) exercise startup, rejection of raw dispatch, recovery, ownership and shutdown. See [the command reference](../../compiler/README.md#running-a-service) for the trusted input boundary. This example uses an independent local database for the fake recipients.

[Delayed delivery tests](delivery.test.ts) withhold the original bank post or ledger write for 100 lookups or watches. Both cases need eventual delivery for progress. An indefinitely missing ledger write can block another client. Two further tests store **both** ledger entries and withhold only the first confirmation for 100 polls. The shared Writer keeps the other customer at `Posted`. With separate Writers that customer reaches `Paid`. Releasing the reply completes both without extra posts or writes. See [why the model initially missed this](../../journal/2026-12-14-identical-replies.md). Compare [recovery in the file publisher](../../journal/2026-12-14-missing-write.md).

Run [`gamma observe`](../../compiler/README.md#checking-the-public-promise) with the same [public promise](promises.json) and [orders](examples.json) for `payout.gamma` and `payout-v2.gamma`. Both versions must preserve the two client views, conditional cancellation and the arguments expected by each recipient.

## Which operation is this for?

[Release two](payout-v2.gamma) compares each approval, post, lookup and ledger request to the order computed from the original ticket. It also compares the returned operation and posting to that ticket and ledger request. [Two controls](boundary.test.ts) change a local call before assignment and a reply after the Writer checks it, even allowing the final evidence hook to accept anything. The first leaves the call unassigned. The second leaves the ticket at `Posted` with no committed local answer. A fabricated but correctly addressed ledger reference still needs the independent record check. The worker checks the full batch on write and the current item on watch. The [handoff controls](../../journal/2026-12-14-the-next-caller.md) drop the second item and watch the first one twice. Release one of the caller remains pinned to its historical source.

## Prove the payment calculation

[Run the Lean check](../../compiler/README.md#exporting-a-pure-function) against the source helper. The [rule](proof/Rule.lean.in) requires the original operation, customer-selected payee, currency and gross. It requires a fee of exactly one percent rounded down, a positive net and conservation of cents. The [proof](proof/Preserve.lean.in) also checks the exported safety conditions for every amount from 1 to 1,000,000,000,000 cents. See [why the model missed a one-cent change](../../journal/2026-12-14-unsampled-fee.md).

After building the CLI, run the complete calculation experiment from the root with Lean 4.22.0 installed by [`npm run tools:lean`](../../scripts/README.md#tools), available on PATH or via `LEAN`. This suite also runs under `npm run verify`. The root command pins the [business rule](proof/Rule.lean.in) by SHA-256 and requires all six outcomes. For each real release and the wrong-call control, [argument proofs](../../compiler/README.md#checking-an-outgoing-argument) cover two approval edges, one post, two lookups and two local handoffs. Each directory includes the matched Gamma lines in `Payment.lean`. The four argument selectors have separate entries in the report.

```bash
npm --workspace gamma-exp4-payments run verify:proof
```

[The driver](verify-proof.ts) checks the required theorem type separately from the proof and rejects any reported transitive axiom outside `propext`, `Classical.choice` and `Quot.sound`. It writes each input, combined Lean file, axiom log and `report.json` into a fresh directory. Use `-- --out NEW_DIR` to choose it. The [fee counterexample](proof/OffSample.lean.in) and [out-of-range intermediate](proof/Overflow.lean.in) require positive proofs of what went wrong. An error or timeout never counts as a finding.

| Control | What must happen |
|---|---|
| Release 1, release 2 and adding zero to net | Prove the full rule. For each program compare 16 real SQLite orders with independently computed amounts, check actual bank invocations and finish the tickets. |
| Add `gross / 20000` to the fee | The sampled decision table stays identical. Prove the rule at 10,001 and its negation at 20,000. The binding must charge 201 instead of 200 at the latter amount. |
| Add a mathematically zero term using `gross * 1000000` | Prove the exact net is unchanged and an intermediate is outside the safe range. The [lost-cent regression](../../journal/2026-12-14-intermediate-cent.md) requires refusal before admission. |
| Pass `gross + 1` only at `Bank.post` | The helper and its proof are unchanged. [Prove the wrong argument](proof/WrongCall.lean.in) at the bank while the other three selectors still pass. Require `post_order` to block the wrong argument before queueing. Then disable just that rule in a second copy. Observe 20,001 cents queued for a 20,000-cent request and require the independent adapter to refuse it before transport (`without-rule.json`). |

These proofs cover the exported pure calculation and selected argument expressions under the original task inputs. They leave the compiler, invocation and serialization to separate checks. Matching the expression says nothing about the identity of a permit or receipt.

## Shared composition check

The [same compiler command](../../compiler/README.md#checking-a-task-and-a-worker-together) that checks the file publisher accepts [payment examples](pair.json), [recipient assumptions](recipient.tla.in) and [public requirements](public.tla.in). The two orders use different currencies and amounts. A posted or written item in this recipient model denotes an effect that reaches its destination even when its acknowledgment is lost. Removing that promise can strand a payment. The release comparison below also covers changes during execution.

## Model the participants together

```bash
npm --workspace gamma-exp4-payments run verify:composition
npm --workspace gamma-exp4-payments run verify:composition -- --only forget-head
```

The root `npm run verify` requires every control below. Each result includes its own replay command in `payments/report.json` alongside the per-case directories. Use the root prerequisites above. The [driver](verify-composition.ts) recompiles all three source files in fresh directories. It prints a results directory containing `report.json`, Gamma source, `Payments.tla`, its [configuration](Payments.cfg), and the TLC log for each case. Specify `--out NEW_DIR` to keep the report at a chosen path.

[The finite environment](samples.ts) calls the compiled initializers, handlers, migration and both views on two specific payments. Both are for 10,001 CHF cents with fee 100. They have different payees, operation IDs, permits, postings and ledger entries. The projection compares the concrete values with independent expectations and carries the result, the command kind, source line and caller identities into TLA+. A new unsupported handler or saved frame fails projection.

[The composition](composition.tla.in) models a FIFO queue, one active batch of one or two and the separate cursor in Writer. It permits either caller order, interrupted writes, repeated timeouts, a mismatched posting, a replay, a substituted entry and an optional upgrade. Input checks use `ENABLED` on the actual `Next`. [The independent policy](policy.tla.in) specifies required inputs, ownership, effect and answer rules. The original program and adding zero to the payment explored 862 distinct states each in TLC 2.19.

| Deliberate change | Required finding |
|---|---|
| Keep the old head after the first confirmation | `Ownership` |
| Add one cent to the net payment | `Arguments` |
| Check only the operation on a storage receipt | `Reply`. The verifier vetoes it, but the expected retry is lost. |
| Expose Posted in the old client after upgrade | `Views` |
| Migrate a payment command to the lookup wait | `UpgradePreserves` |
| Keep the successful bank decision but exclude it from `Next` | `Admits` |
| Remove the independent verifier in the composition | `Reply` |
| Remove weak fairness of advancing work | `Completes` fails |

These are bounded observations of generated TypeScript decisions, with a hand-written composition. The compiler's single-machine `gamma verify` command remains separate. Atomic commits and effect routing are assumptions here. The model omits SQLite encoding, the clock, individual claim generations and the interval between a remote call and a local commit. It cannot prove that the recipients will supply authoritative evidence. The completion property assumes advancing work cannot be starved indefinitely, including at lookup and readback. Compare the [process tests](#compare-both-entry-points) for the concrete failure windows.

### Replay committed work

```bash
npm --workspace gamma-exp4-payments run verify:composition -- --only replay-A
npm --workspace gamma-exp4-payments run verify:composition -- --only replay-B
npm --workspace gamma-exp4-payments run verify:composition -- --only reverse-queue
```

[An observer](observe.ts) reads both payout states, the unassigned queue, current batch, Writer cursor, revision, input, caller and next command kind through a second SQLite connection. [TLC replay](Replay.tla.in) requires those observations after every step of the combined model, including the atomic Writer reply and resumed caller. The full command above also runs these three controls.

The two faithful executions reach the end of 12 observations plus the initial state. In the third, a SQL edit reverses the queued order immediately before flush. Both customers still get the correct answers. Replay must block on observation eight, the attempted flush. The case directories include `commits.json` and `Replay.tla`. This checks the observed fields of these particular histories. The separate process comparison checks additional fields and actual recipient calls.

## Two client versions

`payoutViews.v1` reports `Pending` until both receipts exist. `payoutViews.v2` can report `Posted` with the bank receipt while Writer still owes its answer. Both report `Paid` with the original bank receipt when the ledger confirms. Only the second view includes an entry. The [test](handoff.test.ts) checks the complete shaped values on both sides of a restart.

## A real schema upgrade

[Release 2](payout-v2.gamma) renames the private `permit` field of a suspended task to `authorization` and supplies an explicit migration from the earlier frames. The bank still receives `permit`. The task keeps its original name and both public answer types. Compare it to [release 1](payout.gamma).

[The upgrade test](release.test.ts) stops release 1 at each of the five saved states. Release 2 must produce the same two client answers before recovery, preserve every active outbox command and finish the original request with one post and one storage write. Reopening the upgraded store with release 1 must fail. Run `node --test 04-bench/exp4-payments/release.test.ts` after building the bindings.

A second [upgrade experiment](../../journal/2026-12-14-identical-lookups.md) delays the original command across 50 negative lookups in each release. It distinguishes one send by Gamma, two deliveries by a transport and business effects recorded at the recipient. The confirmation key must survive a late duplicate for the recipient to suppress it.

Run `npx gamma compat 04-bench/exp4-payments/payout.gamma 04-bench/exp4-payments/payout-v2.gamma --json` for the [structural checks](../../compiler/README.md#comparing-releases). The root CI command pins the original source and its protocol import to the SHA-256 digests from `2d1479e`. A future version that changes the shared declarations needs its own copy of the dependency. See `compatibility.json` in the verification artifacts for both expected and actual digests. A change to these pins still needs human review.

## Compare both entry points

Run `node --test 04-bench/exp4-payments/parity.test.ts` after the workspace build. [The comparison](parity.test.ts) withholds a bank acknowledgment until the other caller is waiting for storage. The parent checks both durable bank rows and the outstanding claim, then kills the Gamma process with SIGKILL. It kills the next process after only one caller has received ledger evidence. The TypeScript host closes its service at the corresponding points. The OS and the local filesystems stay running.

Both modes reopen with release 2. Retry, cancellation, both client versions, replay of the first customer's receipt and a wrong entry under the right posting exercise the same pending ticket. After another restart, the correct receipt completes it. The [faults](faults.ts) operate on delivery alone.

A separate test transfers the same SQLite file between process owners. Release 1 starts under `gamma run`. It stops at each of six points from submission through confirmation. A TypeScript host opens release 2, resubmits the original ticket, checks the saved view and finishes any outstanding work. The CLI then reopens release 2. Each run must record just one approval, post, write and watch, with no outstanding step. Only one process owns the file at a time.

The two-caller test reverses which caller loses the bank acknowledgment. The observer reads each database in its own transaction. Those snapshots can differ in time across files. A regression commits a new submission through a second connection between two local reads. Both reads must still show the original state. In each order the two modes must agree on all compared answers, envelope fields, stored commands (excluding boot IDs and lease timestamps), ordered routes, every recipient invocation and both recipient tables. Each side independently must see two post calls, one lookup, one batch and four watches. Sharing a runtime makes agreement alone insufficient.

## What the handoff test checks

The [test](handoff.test.ts) submits 10,001 cents under the same local ID for two customers. The [recipients](providers.ts) compute the fee independently. They keep every invocation in a second SQLite database so deduplication cannot hide an extra write.

1. A's bank posts the order and loses its acknowledgment. B reaches Writer before A.
2. Reopen the database. A recovers by lookup. Flush the ordered batch B, A. Confirm B and stop with A still waiting.
3. Reopen again. First replay B's receipt. Then replace only the ledger entry under A's correct operation and posting. The first fails the Gamma predicate. The second reaches the trusted evidence check and rolls back.
4. Reclaim the abandoned readonly watch after restart. The authoritative answer finishes A. The test requires two post calls, one lookup, one batch write and both clients' own receipts.

[Two independent owners](delivery.test.ts) create identical first batch IDs for different payment operations. Storage uses each operation as its key and both finish. Changing the adapter to suppress repeated batch IDs leaves one ledger entry missing after 100 polls. Never treat the queue sequence as a global operation key.

The local interface accepts one or two items per batch and one batch at a time. Source-level TLC checks cover progress out of the initial payment and storage writes separately. They leave lookup and readback availability to the environment. The independent database check supplies the association between a receipt and an entry. This example assumes trusted approval and bank services, one recovery owner and durable replay of an accepted batch. An operation never accepted by a remote service can remain unresolved.
