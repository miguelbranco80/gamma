# `runtime/` — `@gamma/runtime`

Transactional-outbox SQLite runtime (`node:sqlite`, `PRAGMA journal_mode=WAL`, `PRAGMA synchronous=FULL`) for compiled `.gamma` machines (and TypeScript comparison baselines).

## Exports

Import directly from `"@gamma/runtime"`:

- **`createManagedMachine(machine, opts, handlers)`** — High-level runtime backing generated `create<Machine>(opts)` clients: owns the SQLite connection (or borrows an existing store), drives the built-in `wake()` background pump loop, combines per-send `.gamma` timeouts with graceful shutdown abort into `SendContext.signal`, and preserves `Dispatched` outbox rows across `close()`.
- **`SqliteGammaStore`** — Atomic persistence for `envelopes`, `consumed_events`, `outbox`, `timers`, and `deferred_inbox`, including `v1 -> v2` in-place upgrades, `(attemptId, claimGen)` reply retirement, conditional CAS recovery on abandoned readonly claims, exact-once `timerId` firing, FIFO deferred replay on `enter`, `listActiveInstanceIds()`, derived `deriveWake()`, typed `InstanceAlreadyExistsError` / `InstanceNotFoundError`, and optional `onTrace` observer for TLC trace validation (`B_impl ⊆ B_spec`).
- **`createRunner(machine, store, effects)`** — Lower-level runner decoupling synchronous durable acceptance (`create()`, `dispatch()`) from explicit `pump(id)` / `pumpUntilQuiescent(id)`, executing claimed outbox intents concurrently. [Sibling tests](tests/siblings.test.ts) check that each transport gets a detached claim and that the pump waits for every local result before reporting a failure. Bound raw transport lifetimes yourself. The managed client provides timeouts and shutdown signals.
- **Core types & helpers** — `MachineDefinition`, `MachineClientOptions`, `MachineSnapshot`, `SendContext`, `DispatchOptions`, `StepResult`, `InboundEvent`, `OutboxClaim`, `RunnerEffects`, `SendReply`, `WakeStatus`, `Option<T>`, `NONE`, `some()`, `Result<T, E>`, `ok()`, `err()`, `InstanceAlreadyExistsError`, `InstanceNotFoundError`, `RefinementError`, `ShutdownAbortError`.

Zero external runtime dependencies; requires Node.js >= 24.

A managed client races each send against its declared timeout even if the adapter ignores `AbortSignal`. A late answer cannot dispatch a second event. Closing the client instead leaves the active claim for restart recovery. The provider can still finish a request after the local timeout, so a write may need reconciliation.

[Two pending calls](../04-bench/parallel-replies/README.md#what-does-review-check-with-tlc) illustrate how a stalled low-level adapter can hold one request indefinitely while newer ones time out. The managed client sets its own deadlines. A timeout resolves an attempt locally. The machine may still retry.

### When is a claim recoverable?

For the supplied worker, [one queued write starts at most one adapter call](../04-bench/automatic/handoff/README.md#can-a-restart-send-the-same-text-twice) on a continuous SQLite history. Declaring an operation `readonly` authorizes another call after a lost reply. Only use it when repeating that operation is safe.

Runners sharing one `SqliteGammaStore` [reserve the whole group](src/execution.ts) before calling any adapter. Each reservation identifies one instance, attempt and generation. While a call is live, neither `wake()` nor a manual `pump()` treats its lease as abandoned. Other eligible work remains visible. `Blocked` can therefore mean a local call is the only outstanding work. The runner releases each reservation after reply handling or rejection. A failed call without a recorded answer can then be recovered at lease expiry. A raw runner needs a bounded transport lifetime.

The store checks [delivery counters](tests/protocol.test.ts) before handing off work. Each saved attempt needs a positive safe integer and a generation of at least zero, or at least one once dispatched. The next ID must exceed every saved attempt for that instance. Gaps are allowed. One invalid pending row blocks the whole group. This concerns the store's delivery metadata. An application field of type `AttemptId` may still be zero.

Just before calling an adapter or delivering `Expired`, the runner checks that this boot still owns this exact dispatched attempt, route and generation. An earlier expiry, synchronous adapter or clock callback can cancel a sibling before it starts. The [runner tests](tests/siblings.test.ts) cover those cases. Already started calls may still complete at the recipient. In [two issue orders](../04-bench/automatic/recovery.test.mjs) the same final state accompanies zero writes in one run and one write in the other. If approval is a prerequisite for a write, queue the write only after approval.

Reservations disappear on restart. Use a fresh boot ID and a [single recovery owner](#choosing-one-recovery-owner). Another store cannot see this process's active calls. Opening the same database under a new boot while the old worker runs can reclaim its work immediately. In a [four-process test](../04-bench/automatic/handoff/README.md#what-if-four-workers-recover-the-same-file), live workers lost replies this way. A program retry then sent a second text under a new attempt ID. Neither a timeout nor a lease prevents a remote write from finishing.

From the repo root on Node 24 run `node --test runtime/tests/live.test.ts` for the two-job, reentrant and shared-runner cases.

## Using a generated client

From the Gamma checkout on Node 24 with Rust and npm, try

```sh
npm run build:compiler
export PATH="$PWD/compiler/bin:$PATH"
gamma new --machine ../pickup
cd ../pickup
npm start
npm test
```

[The example](../compiler/starter/machine/main.gamma) has two incoming events. `gamma build main.gamma generated.ts --local` makes the caller bindings. The generated `createPickup` is named after the machine. Open it with a database path or a borrowed store and a map of external implementations. Here there are no external calls.

```js
import { createPickup, pickupViews } from "./generated.ts";
const client = createPickup({ db: "pickup.sqlite", externals: {} });
try {
  const id = "P42";
  if (!client.get(id)) client.create(id, {});
  client.arrive(id, { shelf: "B12" }, { eventId: "arrival-1" });
  console.log(pickupViews.v1(client.get(id).state));
} finally {
  await client.close();
}
```

Save this as `counter.mjs` and run `node counter.mjs` twice. Both calls print `B12`. This example assumes one caller at a time. Choose a unique event ID per logical input and reuse it only for redelivery of that input. The store deduplicates by ID without comparing the payload.

- `get(id)` returns `null` for an unknown ID, otherwise `{ state, version, schemaVer, wake }`. The version tracks writes. The schema version describes the stored shape. Use the public view on `state` for the answer.
- Event methods return `{ accepted, duplicate, deferred, version, state, emits }` synchronously. An ignored event can be accepted and advance the version. Check the actual outcome in the view. A valid event can also leave the state name unchanged.
- For machines with sends or timers, call `client.start()` once to drive background work. To control progress yourself, use `await client.runner.pump(id)` for one sweep or `await client.runner.pumpUntilQuiescent(id, 32)` for up to 32 sweeps. Check `client.get(id).wake` afterwards. A future timer, pending reply or the round limit can leave work outstanding.
- Close the client with `await client.close()`. When you supplied a store, close it separately after all clients finish. A keyed task also has a higher-level [ticket service](#ticket-services).

### Choosing one recovery owner

If two workers can start on the same file, stop the old workers and let outstanding calls finish before enabling `exclusiveRecovery`. For a generated client use a path and set the option at open.

```js
const client = createPickup({ db: "pickup.sqlite", exclusiveRecovery: true, externals: {} });
```

For several clients in one process, open **one** `new SqliteGammaStore({ dbPath, bootId, exclusiveRecovery: true })` and pass it as `db` to each client. Only the store takes the lock. Use a fresh `bootId` on restart. Await each client's `close()`, then call `store.close()`. A client opened with a path closes its own store.

The first successful exclusive open records the requirement in the database. Later opens with this runtime acquire the same lock even if the option is absent or false. A connection already open without the lock must reopen before committing work or starting another adapter once it sees the marker. [Unmarked files](tests/recovery-owner.test.ts) retain the old default. Each `:memory:` store is private.

SQLite holds a write lock in `<database>.owner.sqlite` until close or process exit. Keep that file in place. Use one local path, one runtime version and a filesystem with SQLite locking. Competing opens can raise `RecoveryOwnerError` or a SQLite busy error. Raw SQL, older clients, hard links and copies can bypass this agreement.

A [shutdown test](../04-bench/automatic/handoff/recovery-owner.test.mjs) saves the replacement's text first, then the old adapter's text after `await client.close()`. An adapter can ignore cancellation and a remote operation can finish later. Reconcile an uncertain write or use a recipient that deduplicates retries.

### Background scheduling

Once `start()` runs, each outer commit that changes work, each claim and the end of each local call queue a scan. A newly due alarm or a command from a fast response can therefore start before a slow sibling finishes. One `pump()` still waits for its entire group. The client tracks overlapping pumps through shutdown. Long chains of immediate replies periodically yield to the event loop.

A rejected send leaves the claim for recovery. When its lease expires, a read can be retried and a write follows its `UncertainCrash` handler. A failed background scan or pump also schedules a retry after `maxIdlePollMs` (default 1000 ms) in case no work change was recorded. `onPumpError` observes the failure. It cannot veto recovery. Permanent errors still require intervention. A blocked event loop or a stopped host cannot deliver alarms.

Run `node --test runtime/tests/driver.test.ts` from the repo root on Node 24. The [compiled examples](../04-bench/exp7-pi/driver/README.md) exercise the same decisions in Gamma.

### Choosing the next action

The store's `nowMs` callback must return a safe integer in milliseconds. Fractional values, infinities and values outside the JavaScript safe integer range raise `ProtocolError` before a decision uses them. Generated `init` and `step` functions enforce the same rule when called directly. Choose the clock and conversion in the host. By default Gamma accepts clock regressions. It does not round or synchronize clocks.

`wake(id)` reports the first eligible phase of `pump(id)`. Recovery of abandoned attempts comes first, then due timers, then pending commands. Previously the reason string preferred pending commands even if a timer would cancel them. Use `kind` to decide whether to pump. A reason describes a snapshot and grants no right to execute a particular request.

The [store](src/sqlite-store.ts) shares the row conditions for wake advice and execution. Each phase selects again and checks the appropriate row identity when taking work. At equal future deadlines a timer name wins the display tie. At actual expiry the pump checks recovery first. Run `node --test runtime/tests/eligibility.test.ts` for the 72 combinations and a timer that cancels a pending write.

### Ordering decisions and deadline checks

Set `enforceClockOrder: true` when opening a generated client with a path, a keyed service or a `SqliteGammaStore`. For shared stores, set it on the store. Each new instance saves one integer, its latest committed decision time. A rollback discards that update. Reopening the instance with this runtime still enforces the check even if the option is omitted. Older instances lack that history and remain usable under the default. Opting in refuses to drive or upgrade them. Use a fresh instance to rely on ordered decisions.

A decision clock may tie the last one. A batch containing a cutoff must be claimed at or after the last decision. The fresh sample for each such request must also be at or after the batch claim and the latest decision by the time the gate runs. Equality at the cutoff still delivers `Expired`. A regression raises `ClockRegressionError` with `phase`, `observedMs` and `minimumMs`. The runner does not change the sample.

A stale decision rolls back the whole decision. A stale claim leaves the batch pending. A stale handoff or a rejected reply leaves its claim dispatched. Standard recovery may later report `UncertainCrash` on a write, even when the adapter never ran. A stopped or repeatedly regressing clock can block progress. Wake advice, unrelated instances and actual provider time remain independent. Use one recovery owner and the same runtime throughout.

Run the [store checks](tests/clock-order.test.ts) and the [generated ticket experiment](../04-bench/automatic/handoff/clock.test.mjs) from the repository root after building the compiler.

```sh
node --test runtime/tests/clock-order.test.ts 04-bench/automatic/handoff/clock.test.mjs
```

### Reading after a timer is due

`get(id)` returns a snapshot. A pending timer can already be due while the snapshot still says `Waiting`. An incoming event can run before the timer. To catch up on reopening, use `await client.runner.pump(id)` before reading. The clock can advance again before dispatch. If late arrivals must be rejected, put `if now >= deadline` inside the [Gamma handler](../04-bench/exp6-first-use/appointments/main.gamma) too.

The `wake` object can be `{ kind: "RunnableNow", reason }`, `{ kind: "DueAt", dueAtMs, timerName }` or `{ kind: "Blocked" }`. A future wake time is in milliseconds since the Unix epoch. The [appointment test](../04-bench/exp6-first-use/appointments/appointments.test.mjs) advances the clock without running the timer.

## Checking a request and its answer

When a generated machine lists a reply in `keyedReplies`, the store obtains its original request inside the transaction that retires the matching attempt. A sixth `step` argument carries the route, attempt, generation and payload. The generated decision can use [`assertClose`](src/protocol.ts) to match a field of the saved job to the subject of that request. Failure rolls back the step, including retirement. A direct decision test must supply its own matching request. [Protocol tests](tests/protocol.test.ts) cover missing, mistyped and crossed fields. This assumes the stored values are authentic.

Compiled protocols can attach named predicates to a command and to a particular answer. The [store](src/sqlite-store.ts) evaluates them against the instance context when saving work, opening saved work, claiming a command through the runner and settling the corresponding attempt. Local calls are checked when queued, assigned to a batch and answered. A `ContractError` rolls back that SQLite transaction. The [protocol tests](tests/protocol.test.ts) change a stored destination and return a different, well-typed destination.

Remote requests checked by `defineProtocol` must carry an integer `safeUntilMs` exactly when their operation declares the runner reply `Expired`. This applies to fresh commands, upgrade checks and claims through the runner. A missing cutoff blocks the claim group with `ProtocolError` and leaves pending siblings untouched. Handwritten layouts also follow this rule. Checking presence and type cannot detect a different valid timestamp or a provider delivering late.

A worker's `from` predicate reads the actual ordered requests in `local_calls`. The [queue](src/local.ts) first checks those subjects against their callers. If a decision hands back one answer, its next command is compared with the remaining requests. The caller answer, the worker's new state and the new command still commit or roll back together. On reopening, claim and delivery, the current assigned rows supply the subjects again.

The checks rely on the instance context and compiler. They cannot retract an effect already sent or force a provider to tell the truth. A host that claims rows directly must pass the compiled `machine.protocol.command` validator. The managed runner does so automatically.

## Compare the order before claiming work

Supply `verifyContext` when the original request is available independently of the worker and its database. This example uses an in-memory copy for a test.

```ts
import { isDeepStrictEqual } from "node:util";
import { SqliteGammaStore } from "@gamma/runtime";

const orders = new Map([["one", { req: "q", amount: 100 }]]);
const store = new SqliteGammaStore({
  dbPath: ":memory:", bootId: "test",
  verifyContext(id, saved) {
    return orders.has(id) && isDeepStrictEqual(saved, orders.get(id));
  },
});
```

The callback receives a detached copy of the immutable machine parameters. This excludes mutable state and arguments used only at initialization. It must run synchronously, avoid side effects, never reenter the store and return exactly `true`. Use a trusted local snapshot. Do not wait on another service inside a write transaction.

The store checks creation before `init`, upgrades, event decisions, local caller checks and claim groups. `getContext(id)` reads and checks the saved parameters. A failed check rolls back the transaction. The [order experiment](../04-bench/delivery-audit/orders.test.mjs) leaves both requests pending at generation zero. State inspection with `getState` remains available for diagnosis. This check cannot validate other application data, undo a call in progress or authenticate the independent record.

Set the same option on a generated client when passing a database path or on a keyed service. Configure shared stores directly. Cover every instance ID, including Writer batches and completed tickets during upgrade. The [client and service tests](tests/service.test.ts) cover unknown IDs, failed restarts, detached values and a promise used in place of a decision. [Local calls](tests/local.test.ts) recheck the caller before assignment and reply.

**Enabling the check is a database-wide commitment.** The first transaction that successfully uses the callback records `verifyContext` in `runtime_requirements`. This includes an upgrade that checks existing rows. A failed transaction leaves no new requirement. A standalone `getContext` outside a transaction checks the record without enabling the requirement.

All cooperating workers must then supply the callback, including ones which had the file open earlier. The store checks under the SQLite write lock. A missing callback blocks transactions and `getContext`. Read-only diagnosis via `getState` remains possible. Configure every process before rollout. There is no automatic downgrade. This stores only the name of the required check. A worker with a different callback, an older runtime or direct SQL access can still violate the agreement.

## Shared stores and hooks

New instances record the owning machine alongside the envelope. A managed pump scans its own instances and rejects attempts to drive another machine. Rows from older stores without an owner still support the original single-machine deployment. Identify their owners before combining machines in an existing store.

For verification, `onTrace` receives a detached `TraceStep` for each committed transition. `nowMs` is the clock read by the decision, including replay within that transaction. The callback may run later. On timer delivery this can also be later than the due time. Compare the decision clock against the deadline in the **previous** frame when the transition discards it. The legacy `pastSafeUntil` flag inspects only the resulting payload. See [the two replay checks](../04-bench/tlc.ts).

`store.withTransaction(fn)` accepts synchronous work. Nested store operations use SQLite savepoints. A failure can discard an inner group, and an outer rollback discards every enclosed commit. Trace callbacks receive detached copies in order after the outer commit. A failed observer can be reported through `onTraceError`. Hooks must supply their own delivery guarantees.

Keep `runner.pump` and `runner.pumpUntilQuiescent` outside the transaction. Either call inside an open SQLite transaction throws synchronously, even if the caller never awaits the result. [The reservation experiment](../04-bench/automatic/handoff/README.md) shows why the worker needs a committed outbox before it starts. Direct adapter calls or effects in a host callback remain the host's responsibility.

A runner's `create` or `dispatch` can join the transaction. Its acceptance stays provisional until commit. The runner snapshots nested `execEmit` notifications and delivers them after the outermost commit. Rolling back a savepoint discards that group's notifications. Delivery is best effort. If a queued notification throws, the others still run, then `withTransaction` throws an `AggregateError` saying the transaction committed. Do not submit the work again based on that error. A process crash can lose an in-memory notification. Use a durable command when recovery must track delivery.

From the root, run `npm --workspace @gamma/runtime run check:ts` and `npm --workspace @gamma/runtime test`.

### What happens at the last request ID?

On a fresh instance the first request gets ID 1. Every generated local call or external request allocates a new one. The next unused ID and the envelope revision both have to remain exact JavaScript integers. If either would exceed `Number.MAX_SAFE_INTEGER`, the [store](src/sqlite-store.ts) throws `ArithmeticError` and rolls back the entire transaction, including previously staged commands and event IDs. No counter wraps. Further decisions requiring that increment will fail too. This does not repair a database where an older build already committed an unreadable integer.

The [transaction test](tests/transaction.test.ts) moves the counters directly to the boundary and exercises a two-request decision, the last valid allocation, the next invalid allocation and a decision needing no new ID.

## One local Writer

`store.linkWriter(task, writer, verify)` binds compatible local endpoints on a single SQLite store. Call `flush()` on the returned handle to start the oldest one or two pending entries when no batch is active. The Writer initializer receives `{ batch, head, tail }`. The batch ID identifies a local envelope. Two databases generate the same first ID. A shared recipient must use a durable operation namespace, for example [the operation of each ledger entry](../04-bench/exp4-payments/delivery.test.ts). Each reply must supply the exact original head and evidence accepted by the trusted synchronous `verify(subject, evidence)` predicate. Obtain external evidence outside the transaction. The verifier must be able to check it locally and return a boolean.

A single commit saves the answer, advances its caller and changes Writer's state. A terminal Writer cannot leave any member behind. Outstanding rows pin the operation, reply and declared signature across restart. The first version supports one channel with a single recovery owner. [Independent store tests](tests/local.test.ts) simulate an early completion, an incompatible upgrade, a duplicate answer and a caller resumption rolled back by Writer.

## Delivery checks

Generated machines carry lists of caller events, timer names and full reply names. The store matches each reply to the operation, instance, attempt and active generation. Timer retirement requires a matching name, ID, instance and reached deadline. A stale or mismatched delivery leaves the pending work intact. The runtime rejects malformed channels, including an event with both timer and attempt IDs. An older worker refuses to dispatch a newer envelope.

This check establishes routing. A provider can still return the wrong receipt with a correctly addressed reply. Treat adapters, raw store access and the low-level runner as trusted. From the root after building the compiler, run `node --test 04-bench/exp2-payout/tests/correlation.test.ts` to exercise this boundary.

## Migrating before reads

`store.upgrade(machine)` migrates all owned envelopes for a machine, including completed instances. It rejects a downgrade, a missing migration, a removed timer, operation or deferred event, and a changed outstanding local wait. An error rolls the group back before the first read or send. Call it within an outer `withTransaction` to migrate both participants together. `openTaskService` runs this check on startup. Standalone clients should call `store.upgrade(machine)` before serving a replacement release, including edits at the same schema version. Individual dispatch runs migration checks when the saved schema version or explicit ignore metadata differ.

Compiled machines carry their source locations and explicit handlers in `machine.source`. An active destination must cover the pending operation's currently declared replies and its armed timer. It must continue deferring each buffered caller or timer. Migration does not trigger replay, so a direct handler could let a new caller overtake an earlier one. Older hand-built definitions without locations retain name checks for caller events. Queued timers require source metadata. Neither method can reconstruct a removed reply variant or validate historical payload shapes from a channel name. [The rollback test](tests/transaction.test.ts) checks two envelopes with outstanding work.

A saved explicit `ignore` can remain an ignore or gain a handler. A live handler cannot turn into an ignore. The store records the ignored reply and timer names in `envelopes.ignored_json` alongside the instance ID, schema, revision and state. Decisions, deferred replay and upgrades refresh this evidence atomically. The [restart cases](../04-bench/automatic/ignored-upgrade.test.mjs) also exercise same-version edits and stale revisions. This assumes a trusted database and generated machine metadata.

On older databases the store adds a nullable column. A missing record cannot establish an old ignore across versions. A same-version legacy timer may still be ignored. A pending reply needs a handler without that evidence. Check a copy before deploying, and let the previous release finish affected work or provide handlers if necessary.

Terminal entry stops replay. An early input can therefore remain in `deferred_inbox` after completion. The store keeps those rows unchanged as history and still checks the declared channel and payload. While such rows exist, a migration must keep a completed instance terminal and a live instance active. A live queue must remain deliverable in FIFO order. The [restart tests](tests/terminal-deferred.test.ts) cover completion during replay, direct completion and both migration paths.

The generated `needsActiveTimer` flag means every firing handler leaves via `enter`. The store checks that a snapshot mapped there has one active timer with the expected name. It never creates a new deadline during migration. A definition without the flag lacks that extra check.

A deferred timer keeps its original ID and due time. Both upgrade and replay require the matching `Fired` row for that instance and name. An old row without a timer ID cannot be replayed as a timer. The store refuses duplicate generations in one queue. On replay the old firing leaves any fresh timer of the same name intact. For an armed timer the destination may still handle it directly. An explicit ignore is accepted on same-version restart. See the [deferred timer tests](../04-bench/deferred-timers.test.mjs).

## Ticket services

`openTaskService` backs the generated binding for a public task. `service.for(scope)` accepts a scope established by a trusted application. It derives the operation from the scope and request ID. Identical submissions reopen a ticket. A changed body gives `RequestConflictError`. The caller can read a declared view or request cancellation at the allowed wait. The server owns authentication. Keep the service handle, database and adapters private.

A service always uses the [store's recovery lock](#choosing-one-recovery-owner), also shared by its Writer. Use a dedicated database. The service records the requirement in the same transaction as startup checks and migrations. A failed transaction leaves the previous requirement in place.

If a second process tries to open the same service, it may see `RecoveryOwnerError` or a SQLite busy error during startup. Prefer one long-lived service. A short-lived command can back off and retry **opening** a few times, then report busy. Keep that retry separate from any external write.

A ticket's key is unique within one durable service database. Dispatch all submissions, retries, reads and cancellations for a logical ticket to its original database. The [two-store controls](../04-bench/authority.test.mjs) produce Cancelled in one database and Paid or Published in another, even when there is only one external effect. A recipient deduplicating work does not coordinate cancellations it never sees.

During startup the service checks that each ticket key matches the saved context. A suspended task must have exactly one live external or local request. A terminal task must have none. The current schema's terminal flag must agree with the state tag. An outstanding batch needs a live Writer and vice versa. [Restart tests](../04-bench/exp4-payments/boundary.test.ts) cover missing requests, crossed keys and a false terminal flag. These checks detect inconsistencies under one recovery owner. They cannot authenticate arbitrary database writes.

Call `start()` to recover and drive pending work, then `await close()` to interrupt adapters and leave unfinished claims recoverable. A service polls every `pollMs` (default 25 ms). Each poll can deliver a due timer while an earlier call on that ticket is still running. The store protects that call from lease recovery. Tests can instead drive individual sweeps with `step()` and enqueue a ready batch with `flush()`. If the wake query for one ticket fails, the poll observes errors from previously started calls and continues scanning other tickets. A later poll can retry the failed query. A manual `step()` waits for the whole round before reporting its first failure. An error therefore does not imply that no other ticket progressed.

Trace events omit state values. Event metadata still includes operation identifiers and warrants appropriate access controls. [The runtime test](tests/service.test.ts) closes a worker blocked inside an adapter and reclaims the same request.

## Protocol decoding

`gamma build` creates a single type table with `defineValues`. Pure functions check arguments and results with it even in modules without a machine. The payment [direct-call tests](../04-bench/exp4-payments/boundary.test.ts) exercise the same range as the Lean proof.

`gamma build` supplies `machine.protocol` from the program declarations using `defineProtocol`. Handwritten machines can supply their own. The store then checks arguments, context, current and migrated frames, consumed events, local transfers, queued commands and emitted messages before committing. A keyed service checks existing owned envelopes and outstanding commands on startup. The runner checks the entire pending claim group before transport, then checks a detached copy of the adapter reply before dispatch.

The [decoder tests](tests/protocol.test.ts) corrupt the second of two pending commands. Neither is sent. A malformed external reply leaves the original claim dispatched so its existing recovery policy applies. A malformed record throws `ProtocolError` with the failing field path. Predicates can also raise `RefinementError`. Shape and type checks cannot establish the authenticity of well-formed evidence. Raw database writes, hand-built machines without protocols and direct calls to pure machine methods bypass some or all of these checks.

A `RefinementError` keeps the rejected value in `.value`. Its message prints record fields in sorted order at every level. Two records with the same fields can come from different branches and still give the caller the same diagnostic. List order is preserved. This formatting applies to the message only. An adapter that relies on the byte order of serialized fields needs an explicit encoding.

## Checking a provider's claim

Use `checkedSend(transport, { authorize, verify })` when an adapter has an independent way to validate requests and replies. Pass the resulting function as the generated external method. `authorize(request, attempt)` runs before sending. `verify(request, reply, attempt)` checks a response against the original detached request. Both must return exactly `true` synchronously. The attempt contains the original `instanceId`, `attemptId` and `claimGen`. Neither check changes the payload. [Tests](tests/checked-send.test.ts) cover accidental mutations and a promise supplied as evidence.

A failed check raises `EvidenceError`. A dispatched write may already have taken effect, so the existing uncertainty policy applies even when a wrapper throws. The wrapper does not authorize raw access to a database or authenticate remote services. Use an independent source of truth and keep the wrapper and its configuration trusted. [The Payout restart tests](../04-bench/exp8-outcomes/README.md#can-we-leave-the-gamma-program-untouched) demonstrate why the lookup adapter needs to check evidence too.

## Guarding both routes to success

Use `defineOutcome` from `@gamma/runtime` when a write and its recovery lookup must agree with a trusted order and an independent recipient statement. The [rule](../04-bench/exp2-payout/intro/payout.outcomes.json) describes a payment. [The recorded history](../04-bench/exp2-payout/intro/history.json) uses an ID and amount supplied by the owner before the call.

```ts
import { defineOutcome } from "@gamma/runtime";
import { readFileSync } from "node:fs";

const rule = defineOutcome(JSON.parse(readFileSync("payout.outcomes.json", "utf8")));
const externals = rule.guard({ Bank }, {
  order: instanceId => orders.byInstance(instanceId),
  statement: operation => bankLedger.forOperation(operation),
});
const client = createPayout({ db: "worker.sqlite", externals });
```

Supply the generated constructor, your transport and two synchronous readers. `order` returns `{ operation, args }` from trusted intake. `statement` returns `{ complete, entries }` for just that operation. Each entry has the same operation, the actual committed body and a unique nonempty receipt string. Return plain JSON objects. Keep the authorization stable across restarts. Use a binding independent of the request ID being checked.

If an instruction contains both original fields and an approved message, `concat` can relate them. [Pi](../04-bench/exp7-pi/proposal.outcomes.json) requires `"after:"` followed by the two reviewed items separated by a comma. The approval still comes from the owner. Disagreement blocks either method with `EvidenceError` at the request stage. An audit reports `inconsistent-authorization` even if the request and the stored row both match the erroneous approval.

The wrapper compares the request with the live instruction before calling either method. An append requires a complete, empty statement. With `recipient: "idempotent"`, a retry can also reuse a single matching row and must preserve its receipt. While the transport is outstanding the same wrapper rejects another write for that operation.

Before admitting a positive reply the wrapper requires one matching committed row and compares the reply to that row. A missing reply variant requires a complete empty statement. Timeouts and uncertain outcomes pass through to the program. A failed check raises `EvidenceError` and leaves recovery to Gamma. The [executable example](../04-bench/exp2-payout/intro/guarded.mjs) uses separate ticket, order and payment IDs.

A read before a write cannot exclude another process racing the read or an earlier request arriving later. Use an atomic uniqueness constraint at the recipient for that guarantee. The guard cannot undo a provider's commit. For a bank without synchronous evidence, collect its statement separately and call `rule.audit(history)`. The examples in the contract never authorize live traffic.

[Tests](tests/outcome.test.ts) exercise the integration and the strict JSON format. See [checking an archived history](../compiler/README.md#checking-an-archived-history) for an offline command.

## Integer range

[Generated code and the runtime](../04-bench/automatic/zero-values.test.mjs) use one integer zero. Passing `-0` to a generated client, clock, helper, decision, view or migration gives the same zero as reading it back from SQLite. This also applies to replies, emitted payloads, nested values and the value reported for a failed refinement. [Input snapshots](src/protocol.ts) copy host data before normalizing, leaving caller objects untouched. This costs a traversal of structured inputs. Use Gamma values for comparisons. JavaScript reference identity, getters and property enumeration order are outside the proof. Regenerate TypeScript alongside this runtime to cover the direct entry points.

[Arithmetic](src/arithmetic.ts) accepts safe integer operands and rejects a numeric result outside ±9,007,199,254,740,991 with `ArithmeticError`. Division truncates toward zero. String concatenation requires two strings. [Tests](tests/arithmetic.test.ts) compare numeric boundaries with exact integer arithmetic and check rollback when a timer or lease deadline overflows.
