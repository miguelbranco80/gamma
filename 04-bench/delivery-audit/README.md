# Did the request that left SQLite match the decision?

One change to the saved date was enough to debit twice after a restart. No change to the Gamma file, request key, amount or policy. The [tests](audit.test.mjs) check where two observations of the same operation first disagree.

From the repository root with Node 24, Rust and Java 21 installed, run

```sh
npm ci
npm run build:compiler
npm run tools:tlc
node --test 04-bench/delivery-audit/*.test.mjs
```

Use `TLC_JAR` with an absolute path to select an existing jar and skip the install step. This suite is part of `npm run verify`. It uses local, disposable SQLite databases and mock adapters. No remote requests are made by the tests.

## Four observations

1. [Capture](capture.mjs) copies the result of `init` or `step` before serialization.
2. The store reports each committed step through `onTrace`. Keep the observer across reopens.
3. At a quiet checkpoint, read all command and timer rows for this instance, including cancelled and settled rows.
4. The test adapter records each claim, the controlled time when it received it and the answer it returned.

The [offline checker](check.mjs) matches by instance and attempt, reconstructs pending work, follows cancellations, distinguishes automatic expiry from a send and compares each received answer. It checks timer dates against the actual entry time and the declarations in `report.json`. With `--fixed-window` it also checks each issued command against the first issue time. A run can end without paying. `observedWindows` lists the operations actually seen.

## What changed the verdict?

| Single change | Observation |
|---|---|
| Extend a saved retry by two days | The pending row differs before dispatch. If the test continues, the mock bank forgets the key and debits again. |
| Extend the retry inside the generated executable | The command, row and adapter agree with one another. The first issue plus six days disagrees. |
| Move Pi's stored alarm one millisecond earlier | Completion after 29 ms contradicts the date from the 30 ms declaration. |
| Change Pi's executable timer to 29 ms | The decision already differs from the source declaration. |
| Change the review returned by the adapter only in the recorded evidence | Delivery to the handler no longer matches. |

Payout crosses all three timers in separate reopenings one millisecond before, at and after the boundary. Its first run defers approval and replays it when both checks pass. The payment clock starts 47 ms after creation. A clock taken at creation would be wrong. Twenty further changes to copies of the original payment history must all be detected.

## Scope

Use this experiment on successful transactions of one fresh instance, with a deterministic nondecreasing test clock and at most one claim generation for each command. The process can stop with pending work. A pump must finish before sampling. Abandoned claims, concurrent workers, migrations, local transfers, absolute timers and rollback traces are outside this test. A deferred scan that produces no work contributes no decision here.

The test supplies the matching verified report and the compiled machine from the same input. This check does not authenticate either, prove all executions or establish what a recipient committed. [The outcome audit](../../compiler/README.md#checking-an-archived-history) needs a separate statement for that. A changed valid date is detected in these tests. Production dispatch has no access to this observer's original recording. Captured arguments and replies can contain private values and stay in process memory. CI publishes the test verdicts.

## Can two callers share a recipient?

[The copy check](copies.mjs) compares one queued field with one stored column. The [tests](copies.test.mjs) give each instance a fresh operation key before dispatch. The recipient records that key with the effect. A new read-only connection sees each committed effect once with a unique receipt. Only calls matching the saved instance, attempt, generation and request count as evidence.

Two callers send identical payments. The second commits first. The first loses its reply, and adding one cent to its debit leaves both local histories unchanged. With a retry, the same two sends produce one debit while the bank remembers its key and two when it forgets. The check reports the row count. The [outcome rule](../exp2-payout/intro/payout.outcomes.json) decides whether two debits are allowed and catches a wrong lookup receipt even when the amount matches.

The [phone adapter](../litter/adapters.mjs) needs a separate operation stamp. The test uses a dedicated SQLite connection per operation and a trigger that saves the stamp with the message. Missing stamps, a pre-existing key, a reused receipt or no visible commit leave the comparison open. The check also rejects a projection where a previously visible row changes or disappears. It still assumes a complete append-only record at a quiet checkpoint. A row written and removed between observations can be invisible. A later delivery can change the count.

## Which request fields reached the recipient?

When we can give **one instance and one write method** a fresh recipient for each run, [this experiment](learn-copies.mjs) needs no operation stamp or field map. Supply a reference release you trust, the method, the two fresh SQLite paths, the recipient table and a test that runs to a quiet checkpoint. Build both releases with `--runtime-import` set to the file URL of [record-runtime.mjs](record-runtime.mjs). The [driver](observe-hosts.mjs) shows the setup. For example, inside this directory a camera test can use

```js
import { delivery, learnCopies } from "./learn-copies.mjs";
const record = ({ worker, recipient, run }) =>
  delivery({ worker, recipient, table: "log", method: "Camera.take" }, run);

const rule = learnCopies([await record(first), await record(second)]);
if (rule.status === "identified") console.log(rule.compare(await record(changed)));
else console.log(rule.reason);
```

Each text or safe integer in the request must match exactly one distinct column across the reference runs with one dispatch and one row. A single photo with `frames = saved = 1` leaves two possible columns. Another photo can separate them. The rule then stays fixed. Relearning it after a swap can silently accept the swap. `fixed` lists fields that never varied. Constant output can look like a copy. In the [camera control](learn-copies.test.mjs), a host that hardcodes `autumn-17` passed all ten original exposures. Changing only the episode to `winter-18` revealed the error.

After building the compiler, run the [controls](learn-copies.test.mjs) or the full comparison from the repository root.

```sh
node --test 04-bench/delivery-audit/learn-copies.test.mjs
node 04-bench/delivery-audit/observe-hosts.mjs
```

The camera host substituted the station for the episode on all ten recorded exposures, including a child exit before reply. One row recorded a full card. The phone adapter changed the team count on all 246 comparable runs of its faulty revision. Another revision sent twice and left two messages after a lost reply.

`sends` counts entries to generated write dispatch matched against the outbox. `rows` counts visible recipient records. No dispatch, no visible row, multiple calls or rows, and uncertain evidence stay separate from field agreement. Repeated sends require identical payloads. A correct copy can carry a wrong decision. This checks the observed data only. It requires an independent, complete, append-only table with no other writer. An unrelated writer can fake agreement.

Use disposable test data. To survive a child exit the recorder briefly stores request payloads in a private `.calls` file next to the worker database. The harness removes it on return or error. Killing the harness itself can leave the file behind.

## One history, two ledgers

[This test](delays.test.mjs) changes nothing in PayoutFlow, its compiled code or the database. Two replies and their lookups time out. The worker reopens SQLite twice and ends in `NeedsReconciliation`. The local audit passes. We feed the two actual adapter calls to a simulated recipient in different orders. All times below are relative to the first payment request, which the recipient applies immediately.

The second call leaves one millisecond before day six. The recipient retains an atomic record until the start of day seven. At equality the record can be gone. The same client history is compatible with each row.

| When the second copy can commit | Retention alone | Also reject at or after the original cutoff |
|---|---|---|
| Day seven minus 1 ms | Duplicate, one posting | Too late, one posting |
| Day seven | **Two postings** | Too late, one posting |
| Day seven plus 1 ms | **Two postings** | Too late, one posting |

With reversed delivery, even the original request can be the stale copy. If all copies arrive late the strict recipient refuses them all. The ten-second local timeout limits how long the caller waits. It gives no limit on when a remote effect may happen. The [Lean proof](../counter-proofs/README.md#how-long-can-a-copy-be-delayed) checks the exact delay bound and the alternative recipient rule for arbitrary finite histories. See [how RPC systems handle missing records](../../02-studies/verification-coverage.md#after-records-have-been-collected).

## Can an error hide a completed payment?

[Four histories](disputes.test.mjs) share one final error about the credentials on the current call. On the first call an authoritative refusal can end the operation. After a timeout or abandoned claim a later refusal can coexist with a posting. A lookup can time out or return a true negative before the first copy arrives.

The test keeps a separate ledger, reopens the store and checks the generated `v1` answer on the persisted state. The TypeScript reference makes the same decision. A program edit that treats all refusals as final still passes the original source contract. The [reviewed policy](../exp2-payout/payout.policy) catches it and three changes confined to the public view. Routing every refusal to reconciliation would lose a required example of a final refusal.

## Which order did the service check?

[The order test](orders.test.mjs) keeps an independent input for one instance. The mock compliance service refuses amounts over 50. The threshold belongs to this test only. All six [request rules](../exp2-payout/payout.gamma) and the [owner policy](../exp2-payout/payout.policy) stay enabled.

| What changed | Checks received | Mock bank posted |
|---|---|---|
| Nothing | 100, 100 | Nothing |
| The caller supplied 1 from the outset | 1, 1 | 1 |
| Only the saved compliance request became 1 | Neither, both claims rolled back | Nothing |
| The saved order and both check requests became 1, then the order returned to 100 | 1, 1 | 100 |

In the second run the decisions, database, adapter calls and replies all agree. Only an independent order shows the error. In the last run the offline check can see that the initial commands differ from the delivered requests. By that point a debit has already happened.

We then wrapped the transport with [`checkedSend`](../../runtime/src/checked-send.ts) and ran the generated command rules against the independent order. It stopped both incorrect deliveries before either service was called. Both attempts were already marked `Dispatched`. A new worker cannot infer from that status alone that no transport ran.

A final run moves [the independent comparison](../../runtime/README.md#compare-the-order-before-claiming-work) into the transaction. A wrong submission now leaves no instance. After changing both the stored order and the requests, neither check runs and both rows remain pending at generation zero. Restoring only the order makes `budget_order` fail. Restoring the requests as well lets both checks see 100 and the compliance refusal ends the run with zero postings.

We also tried reopening with only the generated command checks, leaving out the independent comparison. The store refuses both upgrade and claim before any adapter runs. [Connection tests](../../runtime/tests/service.test.ts) cover a worker which already held an open connection, a rolled-back creation and an existing database adopting the check.
