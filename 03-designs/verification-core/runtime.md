# What Gamma should establish once about recovery

[Design overview](README.md) · This is a proposed contract for the [existing runtime](../../runtime/README.md). There is no claim here that the TypeScript or SQLite implementation has been proved correct.

**A due timer is permission to fire.** Suppose an approval is due to expire at noon. At 12:01 an event can still run before the timer. If that event enters another state it can retire the timer. Perfect implementation of this scheduling rule would preserve the race. An application that requires a hard deadline has to check the arrival rule as well.

The [first paired replay](../../journal/2026-12-19-the-clock-and-the-pump.md) reproduces this difference in Payout, including the tie. It also checks a separate clock guard in another machine.

I would ask Gamma maintainers to establish the scheduling rule once for each implementation and configuration. I would ask CI to apply it to each program. Reviewing Payout should not involve following SQL statements through recovery.

## Which implementation is covered?

A profile names a versioned set of runtime rules and the assumptions under which they hold. The first target is one file-backed SQLite store with one recovery owner, generated machine protocols, transactional local calls and the standard runner. Record at least the following.

| Parameter | Changes the answer to |
| --- | --- |
| Storage engine, durability settings, schema, transaction wrapper and fault model | What survives commit, crash, reopen and rollback? |
| Runtime and generated ABI, validation callbacks, entry points, version and upgrade policy | Who can create, change, claim and resume work? |
| Clock policy, representable values, lease rules, worker topology and reservation lifetime | Which deliveries can occur at which samples? |
| Host entry points, request admission, pump and flush policy, notification mode | Which actions run at all, and what can the host report before commit? |
| Service operation descriptors, delivery semantics and independent evidence source | What can already have happened outside the store? |

The [store](../../runtime/src/sqlite-store.ts) requests WAL and synchronous FULL. The argument assumes the intended file configuration actually took effect and the storage stack honors it. SQLite documents [isolation](https://www.sqlite.org/isolation.html), [savepoint release](https://www.sqlite.org/lang_savepoint.html) and [synchronous modes](https://www.sqlite.org/pragma.html#pragma_synchronous). An in-memory test, a process kill, a power failure and restoration of a stale copy are four different fault models. Treat restoring one participant from an old backup as a new recovery protocol.

## The abstract state

Use one transition system, parameterized by the program and profile. Keep a distinction between what is durable, what dies with a worker and what moves independently.

```text
World = (D, V, X)
D = instances, context, revisions, frames, clocks, allocation counters,
    consumed event IDs, FIFO deferred inputs, timers, outbox, local calls
V = current boot, executing claims, pump phase and selected work,
    transaction workspace, pending callbacks and volatile replies
X = messages in transit, recipient state, externally visible effects,
    external inputs, service and clock choices

Step(program, profile, world, choice) → (world', observations)
```

A choice supplies an enabled action and its values. For a concrete replay it also names the relevant IDs, observed clock samples and scheduler order. Deterministic code need not choose again. Omitting unavailable external state from a local check means allowing all compatible `X` behaviors or stating a narrower service assumption.

A committed decision is one possible part of `Step`. Other actions include rejection, rollback, claim, handoff, independent remote work, reply arrival, callback, restart and upgrade. A single atomic action can expose a sequence of decisions to a diagnostic trace and only its final snapshot to a concurrent reader. A policy must say which it observes.

## The rules I would publish

### A. Admission and the outer transaction

1. Load the owner's envelope and check version, configuration and required migration. Route by channel. An invalid channel, a duplicate event, an unmatched generation and an early timer are separate explanations. They cannot authorize the target handler. An independent migration in the same operation must still be accounted for.
2. For a claimed reply, match store, instance, operation, attempt and current dispatched generation. For a timer, match the active ID, instance, name and reached due time. Tentatively retire the matched row. For a terminal delivery follow the terminal rule, including any event-ID bookkeeping. Validate admitted payloads and any exchange rule against the matched request, never a request invented by the caller.
3. Apply [decision semantics](decisions.md) with the transaction's sample. Stage changes in a private workspace. Validate proposals and transfers. A deferred delivery can consume an event ID and update the decision clock without incrementing the envelope revision. A delivery which the source ignores can still have durable bookkeeping.
4. A fresh `enter`, even to the same tag, retires the previous active timers and outstanding prior-state attempts before installing the new work. `stay` preserves unaffected rows. An explicit cancellation and retirement of the input itself still apply. A consumed timer does not return merely because its handler stayed.
5. Include any deferred replay and nested task resumption. An inner savepoint release leaves work provisional. Only the outermost successful commit appends the group's committed observations and state changes. Savepoint rollback discards that group. Outer rollback discards every enclosed group. An exception after commit cannot reverse it.

A crash with no response to the host permits either side of the commit point if the evidence does not distinguish them. A reopened store must agree with the side that actually occurred. A host issuing a second order after an ambiguous response needs an admission identity that survives the uncertainty.

### B. Deferred input and local calls

On `enter` in a nonterminal state, scan deferred inputs in FIFO order with their multiplicity and payloads intact. Preserve inputs still deferred. If a replay enters a new state, restart with the retained earlier inputs followed by the untouched suffix. Stop at a terminal or a pass with no new entry. An already consumed timer event is a queued delivery. Replaying it does not obtain the right to retire a later timer with the same name.

This closure terminates for the current finite inbox discipline because each restart consumes a queued item. A pass with no consumption ends. If a future language feature can append new items during replay, re-establish the termination argument. A failure after several successful inner steps rolls all of them back. The algebra for grouping is therefore important.

```text
stage(a) then stage(b) then fail(c)  →  no committed a or b
commit(a) then fail(b)               →  committed a remains
```

For a store-local reply, binding, queue validation, the worker change, the answer row and the waiting caller's continuation share the enclosing transaction. The [local queue](../../runtime/src/local.ts) is authoritative for the order of outstanding subjects. The trusted evidence callback has to be synchronous and side-effect free under this profile. A failed caller continuation prevents publication of a partial answer. Direct host effects performed by an impure callback would escape this argument.

### C. Scheduling, time and ownership

The [runner](../../runtime/src/runner.ts) scans abandoned work, then due timers, then claims pending commands in a pump round. Keep that order and the points where other operations can intervene. Checking one snapshot, recording a displayed wake reason and acquiring a row are different actions. A later claim or retirement rechecks its conditions. The order displayed by `wake` is no authority to choose a winner.

- A timer becomes eligible at `now ≥ due`. Selection and retirement use the applicable samples. The event can carry the scheduled time while the handler sees the later decision time. A queued caller can precede a pump. A stale timer ID cannot consume a new timer.
- A claim moves a pending row to dispatched and advances the generation. The standard runner [reserves the selected siblings](../../runtime/src/execution.ts) before external calls. Their replies can return in either order. A cancellation can make a sibling inactive before handoff. A lease crossing alone does not reclaim an actively executing local reservation.
- Recheck activity and sample time at handoff. With a cutoff, equality produces `Expired` instead of calling the adapter. The check concerns the local sample. A request already handed off can arrive after cancellation or expiry.
- In the [ordered-clock configuration](../../runtime/README.md), decision samples cannot go backwards for an enrolled instance. Claims and handoffs involving cutoffs have additional ordering checks. Clock ties remain legal. The default profile cannot inherit those inequalities. Neither profile provides a universal clock shared with a remote service.

The [snapshot check](../../compiler/bin/core/eligibility.mjs) now compares `wake`, recovery selection and due timers with independently read rows and live adapter calls on fresh sampled histories. The [two-call test](../../04-bench/automatic/core-runtime.test.mjs) distinguishes one failed transport from its live sibling across their common lease deadline.

`wake` is useful even without a progress proof. At a fixed snapshot, the reported classes of work should agree with the eligibility predicates used by the corresponding operations. Under changes, the operation must revalidate its choice. Proving the first part does not imply the host will ever ask again.

### D. Recovery and the external boundary

| Cut | Durable local fact on reopen | What remains possible |
| --- | --- | --- |
| Before outer commit | Old state and old work | No new handoff from that rolled-back group under the standard runner |
| Committed, before claim | Pending original command | It can be claimed or cancelled |
| Claimed, before adapter | Dispatched, possibly abandoned | A write can produce `UncertainCrash` even if no request left |
| After handoff, before reply commit | Same dispatched row if still active | No effect, delayed effect or completed effect with missing reply |
| During reply transaction | Old state or the whole new group | No partial retirement with a missing continuation |
| After reply commit, before notification | New durable group | In-memory notification can be lost or fail |

Reopening drops volatile reservations and callbacks. It leaves the outside world alone. An eligible abandoned read can return to pending and be claimed under a new generation. An eligible abandoned write produces the uncertain outcome through ordinary dispatch. A replayed read can give a different answer. Its declared absence of side effects is an assumption about the adapter. A stale answer cannot settle the new generation. These are claims about the standard recovery path. Another host which calls an adapter directly requires its own argument.

The last two columns are deliberately asymmetric. Two worlds with the same saved row can have different effects at the receiver. The [recovery literature](../../02-studies/reusable-recovery-proofs.md) shows why the observation boundary determines which crashes can be hidden.

## What the reusable theorem would actually say

Let `C` be concrete runner state and `W` an abstract world. A relation `R(C,W)` decodes durable rows, active claims, pending transaction groups and the external interface. Let `obs` retain just the observations the contract exposes.

```text
Start:    each supported concrete start relates to an allowed abstract start

Simulate: R(C,W) and C → C'
          imply some finite W →* W' with R(C',W')
          and equal observations after hiding declared internal actions

Recover:  for every allowed crash point, each concrete recovery result
          relates to an abstract outcome of that crash and recovery
```

The program is a parameter. Require separately that its generated decisions satisfy the evaluation contract and that the supplied callbacks satisfy their stated interfaces. Decode **all** state used by subsequent steps, including pending data and counters. An unobserved SQL instruction can match zero abstract steps. A failed public call with an observable error cannot silently disappear if the property observes failed attempts.

For safety this gives inclusion of the concrete observed histories in the abstract ones. If every allowed abstract history satisfies a safety property of those observations, so does every covered concrete history. If the abstraction added choices, a violation still needs a feasible concrete explanation. For a claim that an example **can happen**, inclusion in this direction is insufficient.

Progress needs more. Show that an infinite run making only invisible implementation moves cannot indefinitely prevent a required abstract action under the host assumptions. Account for blocking adapters, repeated rollbacks, services that never answer, time that stops and endless restarts. Either exhibit a decreasing measure or specify a service or scheduling premise with an owner. Fair processing of a queue is weaker than eventual availability of a receipt. A statement about a deadline needs actual timing bounds.

## Implemented abstract laws

[Protocol.lean](../../compiler/bin/core/Protocol.lean) proves invariant transfer through atomic groups and conservation of a FIFO queue of distinct routes. [The controls](../../04-bench/automatic/core-protocol.test.mjs) include a rollback between assignment and publication. The relation specifies what the store must establish. It assumes the failure leaves published state unchanged. It does not prove that a particular database or callback implements the relation. [Recorded executions](../../04-bench/automatic/core-transactions.test.mjs) now supply instances of the relation from two SQLite batches. A permissive callback can satisfy the premises with a false receipt.

The [worker counting proof](../../compiler/bin/core/Claims.lean) now shares the committed request count with the application table in [generated Lean](../../compiler/bin/core/counts.mjs). It bounds settlements for reads and writes. Only writes receive an adapter-call bound. The proof permits a claim with no handoff, or several handoffs for a reclaimed read. It abstracts away concrete keys and claim generations. The [replay observer](../../compiler/bin/core/transport.mjs) checks actual reservations and adapter entries against the original commands, reply generations and final SQLite statuses. A [connection-local log](../../compiler/bin/core/outbox.mjs) also captures the sequence of outbox writes surviving rollback in fresh applications. The observer compares independent reservations, calls and accepted replies in order across boots. [Loss and expiry tests](../../04-bench/automatic/core-transport.test.mjs) exercise these differences. A comparison at selected cuts leaves the implementation argument open for other histories.

[Generation exclusion](../../compiler/bin/core/Outbox.lean) fixes one instance, attempt and operation. After a reset to generation *g*, any later accepted reply must have generation greater than *g*. A retired row stays retired. The [simulation](../../journal/2026-12-19-keeping-the-generation-in-the-proof.md) maps a log of individual changes to the worker counts, including a skipped handoff. [Generated instances](../../compiler/bin/core/generations.mjs) check each observed row from issue through reopen and instantiate the simulation with the recorded handoff count. The statement permits any read reset. It leaves lease eligibility and concrete key selection to separate checks.

[Wake.lean](../../compiler/bin/core/Wake.lean) proves that scanning any finite list of fixed work returns a correct wake time. It defines eligibility independently of the minimum calculation. The [bridge](../../compiler/bin/core/wake-law.mjs) requires the reported answer to agree on the observed list, including the current boot and the exact held generation. A timer name chosen at a tie and the priority of ready jobs are separate executable checks. Transaction ordering, future observations and the fairness of the polling host still need their own arguments.

## How I would establish it

1. **Make the contract executable at small sizes.** Use a TLA+ runtime model with a small nondeterministic decision interface, independent of Payout and Writer. Check cancellation and generation races, two-item FIFO replay, repeated crash cuts, post-commit callback failures and nested rollback. Include counterexamples for changed rules. This first result is bounded.
2. **Compare the real implementation independently.** Drive the public runner at the same cuts. Inspect persisted rows on reopen, the host return, and the receiver log separately. Match only the fields actually observed. A matching sample is conformance evidence. An unexplained mismatch blocks using that profile.
3. **Prove reusable parts.** Good early Lean targets are the multiset of ownership transfers, finite deferred replay, generation exclusion, atomic group composition, and a parameterized simulation lemma for an abstract transactional store. State the store and callback assumptions as premises. Re-run the proof against every changed definition.
4. **Close or report the last gap.** A theorem about a mathematical store and a differential test of TypeScript still leave the TypeScript-to-model connection conditional. A stronger claim needs a verified implementation subset, validated code generation, or a separately checked refinement for the actual code. Until then the report should say “under runtime contract R, exercised against build B”.

Cache evidence by the implementation, contract, configuration, dependencies and fault model it covers. A change in a handler requires a new program argument. A switch to multiple recovery owners, a new scheduler or another database invalidates the affected runtime argument. A service policy change can leave the transaction proof intact while invalidating the business conclusion.
