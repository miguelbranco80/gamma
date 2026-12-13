# Gamma designed around a payout obligation

**Alternative language design, 13 December 2026.** This is pseudocode. Nothing here compiles in today's Gamma. No type checker or prover has checked the rules. Compare the [working flat statechart](../04-bench/exp2-payout/payout.gamma), the [independent contract](payout-contract.md) and the [research on one-use permissions](../02-studies/authorization-and-linear-types.md).

**Design question.** What if the durable thing a program owns is a promise to a caller? The machine state is then one implementation of that promise. We can change the shape of the state without changing what we owe.

Imagine approving 100 for request A. The bank posts the payment and its reply gets lost. We then deploy a release that changes how receipts are decoded. The program must still settle *A for 100*, learn that A definitively failed, or give a durable case owner responsibility for finding out. The new decoder cannot decide that a receipt for B is close enough.

## What the promise looks like in Gamma

The first declaration is independently owned. It mentions events and evidence available to a reviewer. The workflow may depend on the promise. The promise cannot import the workflow's internal states. Here is a slice of the [complete proposed contract](payout-contract.md).

```gamma
promise PayoutPromise(i: Intent) observes Caller, Checks, Approvals, Wire, Ledger, Cases {
  let q = i.request

  under Integrity {
    always Wire.payout(q, op) implies
      Checks.bothPassed(i) and Approvals.firstValid(i, op.grant)
      and op.intent == i and Wire.sameOperationSinceFirst(q, op)
    always Wire.payoutCalls(q) <= 5
  }

  under Integrity + BankAgreement {
    always Ledger.postings(q).count <= 1
    always Caller.paid(q, r) implies Ledger.matches(i, r)
  }

  under Integrity + BankAgreement + Recovery {
    Caller.admitted(i) leads_to Caller.outcome(q)
    Caller.cancelAccepted(q) leads_to Caller.cancelled(q)
  }

  under Integrity + BankAgreement + HealthySchedule(i) {
    Caller.submitted(i) leads_to Caller.paidFor(i)
  }
}
```

Each admitted promise binds the original intent for its request. A later conflicting submission cannot bind a different intent. A clause is universally quantified over matching observations. `under` names separately reviewable hypotheses. `Integrity` concerns storage, input and evidence integrity. `BankAgreement` is the provider contract. `Recovery` adds progress assumptions. `HealthySchedule` describes prompt service and inputs independently of calls made. `op.grant` denotes the approval bound to the operation. A fresh eligible submission is required for the healthy clause. Rejecting everything violates it. Each observer definition, including `sameOperationSinceFirst`, is part of the review.

Each promise admits several kinds of evidence. A finite trace can violate safety, a bounded model can exhibit a loop, and a proof can establish the clause for all admitted behaviors. A tool must report which it performed. In particular, `leads_to` cannot be certified by reaching the end of one successful trace.

## What the application author sees

Here is the payment part first. The application imports a protocol whose operations construct checked, atomic transitions. The language infers the request, operation, attempt number and deadline from the current state. A handler runs once on a snapshot and returns a proposed commit. No network call happens while it runs.

```gamma
workflow Payout(i: Intent) implements PayoutPromise(i) {
  state Awaiting(ready) until ready.due {
    on Approve(bytes) =>
      match verify(ready.intent, bytes) {
        Invalid(reason) => keep ready audit InvalidApproval(reason)
        Valid(grant)    => beginPayment(ready, grant, now)
      }
    on Cancel => cancel(ready)
    on Due    => rejectExpired(ready)
  }

  state Paying(p) {
    on Bank.Paid(receipt)        => settle(p, receipt)
    on Bank.Refused(final)       => rejectDefinitive(p, final)
    on Bank.Expired              => handOff(p, Cutoff)
    on Bank.Unknown | TimedOut | UncertainCrash => lookup(p)
    ignore Approve, Cancel
  }

  state Looking(p) {
    on Bank.Found(receipt) => settle(p, receipt)
    on Bank.Missing | TimedOut =>
      if now >= p.cutoff { handOff(p, Cutoff) }
      else if p.attempts == 5 { handOff(p, Exhausted) }
      else { waitRetry(p, now) }
    ignore Approve, Cancel
  }

  state Backoff(p) until p.wake {
    on Due =>
      if now < p.cutoff { retry(p, now) }
      else { handOff(p, Cutoff) }
    ignore Approve, Cancel
  }
}
```

There is nowhere to put a replacement amount, approval, key or deadline on retry. The [current bank call](../04-bench/exp2-payout/payout.gamma) accepts these separately. A good opaque library can remove those arguments too. The stronger test is whether we can safely **join independently obtained values** such as a payment and a receipt.

```gamma
settle(paymentA, receiptB)      // needs Receipt(opA), has Receipt(opB)
settle(paymentA, receiptA)      // still checks if the receipt arrived by lookup
retry(waitWithCount5, now)     // cannot construct Waiting with count 5
keep paymentA and settle(paymentA, receiptA)  // uses the same owner twice
```

These are predicted judgments. Read each example independently with a compatible phase. Two unknown operations might actually be equal. The first call needs evidence of that equality. Comparing the amounts would not supply it.

### The other half of the same workflow

```gamma
init(admission) =>
  startPair(admission, Budget, Compliance, checkTimeout: 10s, due: now + 30s)

state Checking(pair) until pair.due {
  defer Approve fifo

  on Checks.Pass(j, result) =>
    match recordPass(pair, j, result) {
      More(rest) => keep rest
      Both(ok)   => awaitApproval(ok, now + 24h)
    }

  on Checks.Fail(j, result) =>
    drain(recordFailure(pair, j, result), Rejected(result.reason))

  on Cancel => drain(pair, Cancelled)
  on Due | Checks.TimedOut | Checks.UncertainCrash =>
    drain(pair, Rejected(ChecksExpired))
}

state Draining(group) {
  on Checks.Drained(j, evidence) => finishOne(group, j, evidence)
  on Checks.TimedOut(j) | Checks.UncertainCrash(j) => recancel(group, j)
  ignore Approve, Cancel
}
```

`keep` preserves the deadline. On entering `Awaiting`, replay the entire deferred FIFO ahead of fresh input, stopping at the first valid approval and consuming later approvals under the new policy. Replay and the resulting outbox are part of the same transaction. At or past an absolute deadline, run the due transition before accepting a competing event for that phase. Re-evaluate the event against the new phase. Discard stale attempt replies. This resolves a [race the current timer delivery order permits](payout-contract.md#three-ways-a-locally-sensible-decision-can-fail).

Here `TimedOut` on a payment means the payout attempt timed out. A lookup timeout is a distinct event. Provider messages retain their original operation kind. A failure with no live sibling can reject immediately. Otherwise `drain` schedules one cancel per remaining job. `finishOne` removes only the confirmed job and commits the saved outcome when the group becomes empty. A timed-out cancellation keeps ownership. Cancel uses a five-second timeout. The check service must remember cancellation even when it beats a delayed start. A lost start reply never counts as confirmed cancellation.

The two state blocks above are parts of one declaration. The four public automated outcomes are `Paid(receipt)`, `Rejected(reason)`, `Cancelled` and `NeedsReconciliation(caseId)`. An old client still expecting a key must receive that key through a stable projection. Incoming operations that have already finished are deduplicated before dispatch. Ignoring a late cancel reports “too late” to the caller. Invalid evidence cannot be delivered as a successful event.

## What a protocol author has to specify

The interesting work sits under verbs such as `settle`. This section exposes it. There is one total, pure language for definitions, decisions and proofs. Long-running behavior comes from repeated transactions and external events. The proposed kernel would check every branch of each decision. It does not require a workflow to terminate before its next event.

### 1. Separate data, evidence and authority

```gamma
type Request = { caller: Caller, id: RequestId }
type Intent  = { request: Request, amount: Positive, reference: Option<Text> }
type Op      = { intent: Intent, grant: Grant(intent),
                 provider: Provider, key: Key, cutoff: Instant }

opaque Grant(i: Intent)
opaque Receipt(o: Op)
opaque FinalRefusal(o: Op)
opaque Passed(i: Intent, kind: Check)
opaque Closed(j: Job)
linear Owner(i: Intent, phase: Phase(i))
linear Live(j: Job)
```

A type can depend on an immutable value. `Receipt(o)` is a receipt for this operation. `1 x` below consumes a binding once. `0 h` is a proof used only for checking. Unmarked data are copyable. Restricted constructors are private to the protocol or validator. Observing a field of a linear value borrows it. Every returned container keeps the usage discipline of what it contains, including on error paths.

The copyable grant records approval, including the approver and epoch. It cannot begin a payment by itself. A unique `Owner(i, Ready(...))` is also required. The first valid grant and both check results survive in the audit record. The exclusive right changes phase. The outgoing packet contains only copyable data. This follows the [RPC distinction in Grove](../02-studies/protocols-recovery-and-progress.md).

```gamma
verify   : (i: Intent) -> Bytes -> Invalid + Grant(i)
readPaid : Bytes -> Invalid + (Σ o: Op, Receipt(o))

match readPaid(bytes) {
  Invalid       => lookup(p)
  (other, r)    => match equal(other, p.op) {
    Same(eq)    => settle(p, transport(Receipt, eq, r))
    Different  => quarantineAndLookup(p, bytes)
  }
}
```

This example handles a raw payout reply while a payout is in flight. `Σ` packages an operation with a receipt indexed by it. `transport` rewrites the receipt's type using a checked equality. A simpler decoder taking the expected `o` can hide both steps. The claim gate first checks the current instance, operation kind, attempt and claim generation. The decoder authenticates the response and checks its provider, key, intent and receipt binding. Where a bank returns only a string, any missing association needs a trusted, operation-specific channel or a separate query. Attaching the expected type to arbitrary bytes would defeat the design.

The adapter must map an attempt-specific `Fatal` to `Unknown`. Only an authoritative refusal that excludes every posting for this operation yields `FinalRefusal(o)`. For read failures, use the ordinary missing/timeout path after recording the discrepancy. Neither a timeout nor a cache miss proves nonpayment.

### 2. Index the next legal move

Here is a possible core below the surface states. `Phase(i)` is a family of legal phases for request `i`. `Awaiting`, `Paying`, `Looking` and `Backoff` correspond to `Ready`, `InFlight`, `Searching` and `Waiting`. Payment phases require `o.intent = i`. The following equations omit implicit parameters inferred from their input.

```gamma
CheckPhase(i, pending, passes, due)
DrainPhase(i, pending, target)
Ready(i, both, due)
InFlight(o, n)          where 1 <= n <= 5
Searching(o, n)         where 1 <= n <= 5
Waiting(o, n, wake)     where 1 <= n < 5
Done(i, outcome)

Step(i, from) =
  Σ to: Phase(i), Σ commands: List<Command>,
    (1 next: Owner(i, to), 0 allowed: Legal(i, from, to, commands))
```

Think of `Step` as a sealed proposed commit. The next owner lives inside it. A finished owner is a sealed record with no further payment transitions. A nonterminal owner includes exactly the outstanding resources described by its phase. Only the store can install a step. `Legal` is an independently reviewed relation defined by transition rules. It constrains the exact commands and, implicitly here, the consumed event, trusted clock sample and changes to durable resources. An unconstrained `Legal = True` would make the whole exercise pointless.

For example, write `t` for the trusted time supplied to this decision, `P(s)` for `Owner(i, s)` and `Move(s, dest, cs)` for the corresponding `Step` restricted to target `dest` and command list `cs`. The following signatures describe primitives to be implemented and checked against those rules.

```gamma
beginPayment(1 a: P(Ready(i, both, due)), g: Grant(i),
             t: Instant, 0 h: t < due)
  -> Move(Ready(i, both, due), InFlight(open(i, g, t), 1),
          [Pay(open(i, g, t), 1, timeout = 10s)])

lookup(1 p: P(InFlight(o, n)))
  -> Move(InFlight(o, n), Searching(o, n), [Find(o, timeout = 5s)])

waitRetry(1 p: P(Searching(o, n)), t: Instant,
          0 room: n < 5, 0 fresh: t < o.cutoff)
  -> Move(Searching(o, n), Waiting(o, n, t + 5s), [WakeAt(t + 5s)])

retry(1 p: P(Waiting(o, n, wake)), t: Instant,
      0 due: wake <= t, 0 fresh: t < o.cutoff)
  -> Move(Waiting(o, n, wake), InFlight(o, n + 1),
          [Pay(o, n + 1, timeout = 10s)])

settle(1 p: P(s), r: Receipt(o), 0 waiting: s in {InFlight(o,n), Searching(o,n)})
  -> Move(s, Done(i, Paid(r)), [])
```

`open` deterministically freezes the admitted intent, approval data, configured provider, unique scoped key and `t + 6d`. The namespace and key allocation come from admission and cannot change when re-evaluating the transaction. Equality compares stable canonical data, including the grant identifier and its authorized fields. Proofs are erased. Each `Pay` is a single durable reservation for that same operation. Its ordinal differs from the runtime's outbox ID, which also counts checks and lookups. A successful comparison supplies the erased premise in that branch. The `Due` event supplies the matching timer evidence. The trusted clock input cannot be replaced with an old constant.

One typical obligation can be discharged by reading off the indices. A value of `Waiting(o, n, wake)` implies `1 ≤ n < 5`. Thus `n + 1 ≤ 5`. Replacing `n + 1` with `1` still produces a number in range. It violates the **transition equation**. With only a range refinement on the destination it would pass. Replacing `o` with another well-formed operation likewise fails the equation.

### 3. Do not let the helpers hide the protocol

For each rule below, all unmentioned identity fields stay unchanged. A linear product `A ⊗ B` needs both owners. `Jobs(J)` owns exactly one `Live(j)` per member of the finite set J. The job ID includes the intent identity, check kind and an allocation ID. Creation records it atomically with the command. Each check kind starts once in this example.

```gamma
take(1 jobs: Jobs(J), j: Job, 0 present: j in J)
    -> Live(j) ⊗ Jobs(J minus {j})

close(1 job: Live(j), proof: Closed(j)) -> Unit

finishOne(1 d: P(DrainPhase(i, J, target)), j: Job,
          evidence: Closed(j), 0 present: j in J)
    -> Move(DrainPhase(i, J, target),
            if J == {j} then Done(i, target)
            else DrainPhase(i, J minus {j}, target), [])
```

The implementation splits the owner into its context and jobs, calls `take` and `close`, and rebuilds it. Completion evidence for J's other member cannot close this one. An unknown reply is recorded separately and leaves the outstanding job live. `Closed(j)` must include final evidence that a delayed start cannot revive `j`. This is an assumption on the service and decoder. A local outbox cancellation supplies no such evidence.

| Remaining rule | Evidence or condition | Obligations after commit |
|---|---|---|
| Start checks | Fresh admission, two distinct job IDs | Both jobs, two ten-second requests and one 30-second deadline |
| Record pass | Current job, final evidence for it and `Passed(i, kind)` | Remove only that job, retain its result. Enter approval waiting only with both passes for `i` |
| Drain on failure | Matching final failure | Close failed job, preserve rejection reason, cancel each remaining job or finish if none |
| Drain on cancel or expiry | Eligible cancel or check timeout | Keep all unresolved jobs and target. Subsequent cancellation timeouts resend for the same jobs |
| Cancel or expire while awaiting approval | No open payment, checks closed | Final negative response. No bank command |
| Reject after sending | `FinalRefusal(o)` for the outstanding operation | Final rejection with retained evidence |
| Hand off | Expired reservation, expired retry window or exhausted attempts after lookup | Atomically transfer `Unresolved(o)` to a unique case owner and publish its ID. Never create another automatic `Pay` |
| Ignore, defer or invalidate input | Event and phase permit that disposition | Preserve the owner. Change only the permitted audit, deduplication or ordered inbox records |

A handoff is a local durable transfer. Sending an email and hoping someone reads it would leave the proof obligation open. `Done(i, NeedsReconciliation(id))` is legal only alongside the case record. A crash between a provider call and its acknowledgment leaves the operation unresolved. It cannot recreate an unused approval.

## Where ownership lives when nobody is running

A serialized owner is copyable bytes. The design gives exclusive authority to the current **committed version**, never to whoever decoded a copy.

1. Atomically bind `q` to immutable intent, a durable identity and a provider key. Concurrent creators either join or conflict. Only the winner gets an initial decision.
2. Read a versioned frame in a transaction. Authenticate the event, validate the stored representation, check claim or timer identity, and lend the decision a single owner. Independent readers can speculate but cannot execute the commands.
3. Commit the replacement frame, consumed input, ordered inbox, timers, outgoing intents and any case transfer together, conditional on the original version. A losing proposal has no effects. Failure before commit leaves the prior owner in the store.
4. A worker claims a payout attempt. The adapter may issue it at most once and any explicit retry needs a new reservation. Recheck the cutoff at issuance. Fence late replies by attempt and generation. On abandoned mutating claims, enter uncertainty and look up the operation. Read-only lookups may be reissued with a fresh generation. A worker whose lease expired may still transmit before the cutoff. The [provider contract](payout-contract.md) must cover late copies.
5. Recovery can reconstruct an owner from the current validated frame exactly through the same transaction gate. Persist the data needed to recheck indices. Never serialize a proof bit saying “trusted”. Invalid stored evidence blocks ordinary dispatch and requires an explicit recovery policy.

These rules require changes outside the language. The [SQLite store](../runtime/src/sqlite-store.ts) already commits many of these records together. It lacks the proposed cross-instance admission rule and case transfer. The [runner](../runtime/src/runner.ts) checks time before calling the adapter. It cannot compel a remote ledger to enforce expiry.

### An execution across a deployment

| Step | Durable fact | What the new code may conclude |
|---|---|---|
| Admit A for 100, B for 100 | Distinct intents and keys | Equal amounts do not make receipts interchangeable |
| Budget A passes, two approvals queue | Compliance A live, first invalid, second valid, original due time | Reordering approvals is observable through the decision audit |
| Upgrade, compliance passes in time | Both checks passed for A | Replay both. The second approval creates `oA` once |
| Bank posts, worker dies | `InFlight(oA, 1)` and an abandoned claim | The bank may have posted. Query `oA` |
| Old lookup representation returns B's receipt | Wrong operation | Cannot construct `Receipt(oA)`. Preserve uncertainty |
| Retry timer fires inside the window | Same `oA`, second reservation | A matching duplicate response can resolve A. Only the provider can suppress a duplicate posting |
| Alternative recovery on day eight, lookup misses | `oA` still has its original cutoff | Transfer the unresolved obligation. Never issue a new payout |

### Migration itself has a dependent type

```gamma
upgrade(1 old: Snapshot(v, q, facts))
  -> (Σ facts2: Facts, (1 new: Snapshot(w, q, facts2),
                        0 proof: Preserves(facts, facts2)))
   + Pinned(1 original: Snapshot(v, q, facts))
   + Blocked(1 original: Snapshot(v, q, facts), reason: MissingEvidence)
```

The last two arms return the original owner to its existing version. Pinning requires a compatible old worker. A blocked upgrade is a compatibility failure whenever the release must resume that work. Nobody is allowed to use `Blocked` as proof of successful migration. The first arm ranges over both new facts and their representation. The proof concerns the **whole suspended protocol**.

- Preserve the scoped intent, job IDs, passed evidence, payment identity, reservations, claim fences and original absolute times. Preserve pending input order and deduplication. Decode delayed replies using their original wire versions. Translate timer names without creating new waiting periods.
- Allow internal state splitting and representation changes. Relate old and new frames through the same public facts and the same outstanding duties. Preserve old status and receipt projections. An unchanged client must still compile and work. A new reference defaults to absent only if the old promise permits absence.
- Demand an explicit source of evidence. Today's [approval fixture](../04-bench/exp2-payout/approval.gamma) checks a synthetic string that omits the amount. A saved request amount proves what the program was told. It cannot prove what a person approved. Likewise an old missing handle may be enough to infer a pass only given a proved invariant about the released writer and a trusted history.

For a v1 payment the [existing migration](../04-bench/exp2-payout/payout.gamma) derives the key from `req`. The derivation is valid only if the released adapter actually used that namespace and encoding. If already sent, obtaining a fresh approval cannot undo the old effect. Preserve the original operation, investigate its outcome and record any evidence gap. A stronger protocol may need a legacy path. Fabricating a proof in the decoder is the worst possible upgrade.

## What should still be readable at review time?

A business reviewer should read the [promises and assumptions](payout-contract.md), a changed policy and examples like the two equal-amount requests. A workflow reviewer should be able to follow the handlers and see the exact operation a compiler inferred. A protocol reviewer must also see every rule that mints evidence, moves ownership or permits an effect. The same person may wear all three hats.

An example diagnostic would be “The lookup returned a receipt for B. This handler must settle A. Comparing amount 100 establishes only the amount. Match the provider and operation ID, or leave A unresolved.” When the checker only sees symbolic indices, report the two source bindings and the missing equality. Do not claim to know they differ.

No local rule above says that a cancellation answer will ever arrive. No theorem about well-typed frames by itself establishes that yesterday's client will make progress after tomorrow's rollout. Those require a behavior argument over the store, workers, environment and upgrades. The [design decision and proof plan](protocol-core-decision.md) work through the missing arguments and compare smaller alternatives.
