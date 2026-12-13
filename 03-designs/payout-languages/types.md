# C · Types that remember which payment

[Compare the three designs](README.md) · [Read the public promise](../payout-contract.md)

**Design only.** Imagine that a reviewer can read `Receipt for order` as a precise type. A receipt for another order will not fit, even if the amounts are identical. The hard part is making that idea work when the answer arrives as bytes, when the program restarts, or when someone changes its representation.

This design puts dependent types in ordinary interfaces and keeps proof terms out of ordinary handlers. The [earlier mathematical sketch](../gamma-payout-protocol.md) gives a view of what the compiler would need to check.

## Read a retry first

```gamma
on RetryDue(payment) {
    match window(payment, now) {
        Closed(expired) => handOff(expired, Expired)
        Open(permit)    => retry(permit)
    }
}

fn retry(permit: RetryPermit)
    -> Paying the same order on the next attempt
       issuing Pay for that order and attempt within 10s
{
    let next = advance(permit)
    return Paying(next) issuing Pay(next.order, next.attempt, timeout: 10s)
}
```

The two lines after the arrow are the proposed **type** of a decision. Each name has a definition. A retry returns the same order, the previous attempt number plus one, and exactly one payout reservation for those values. The ten seconds specify the request timeout. The provider does not promise to respond in ten seconds.

This prose-like notation deserves skepticism. To see whether the meaning is actually precise, expand it once.

```gamma
fn retry(permit: RetryPermit)
    -> Decision {
        state: Paying(permit.order, permit.attempts + 1)
        commands: [Pay(permit.order, permit.attempts + 1, timeout: 10s)]
    }
```

This is a record describing the only permissible result. It depends on the input value `permit`. Its fields can be mentioned during checking even after the body consumes that permit. A reviewer could prefer the expanded form. Both are candidates for the same interface, with one checked meaning.

## Where the facts come from

```gamma
record WaitingPayment {
    order: Order
    attempts: 1..4
    wake: Instant before order.cutoff
}

choice Window for payment at time {
    Open   owns payment when payment.wake <= time < payment.order.cutoff
    Closed owns payment when time >= payment.order.cutoff
}

fn window(payment: WaitingPayment, time: DueTime for payment)
    -> Window for payment at time
{
    if time < payment.order.cutoff { return Open(payment) }
    return Closed(payment)
}
```

`DueTime for payment` comes from a current timer delivered at or after its original wake time. `Open` packages the waiting owner and the two comparisons. That package is the `RetryPermit`. `Closed` returns the same owner with evidence for expiry. Each branch must use the owner once. The two branches cover the legal input domain because the dispatcher has already ruled out early delivery.

A permit belongs to this decision. It cannot be saved for another transaction, passed to another request or handed to a background worker as a permanent license. The outbox contains the actual order and deadline, never the permit. At transport issuance the adapter still has to check time. At bank acceptance the [provider agreement](../payout-contract.md#assumptions-by-claim) still matters.

## Build the protocol out of relationships

The following is the proposed public vocabulary for protocol authors.

```gamma
type Grant for intent
type Order for intent
type Receipt for order
type FinalRefusal for order
type Passed for job
type ClosedJob for job

owns Jobs for pending
owns Ready for intent
owns Payment for order at attempt
owns Unresolved for order

fn settle(payment: Payment, receipt: Receipt for payment.order)
    -> Paid with receipt

fn handOff(payment: Unresolved, reason: Reason)
    -> NeedsReconciliation with a durable case for payment.order
```

`for` binds a type to an immutable value. `owns` requires a single transfer or final use of the corresponding resource. Evidence such as a receipt is copyable. Authority to change a payment is exclusive. The terminal constructors require final evidence or a committed case transfer. A generic `done` function would bypass the protocol.

A sealed order fixes the admitted intent, grant, provider, original key and cutoff. The type of `settle` cannot establish that someone really signed that intent. Only the trusted validator can introduce a grant. The language can ensure the rest of the program keeps using the grant for that intent.

### Start checks and account for their results

```gamma
on Admitted(intent) {
    let jobs = start(intent, [Budget, Compliance], timeout: 10s)
    return Checking(jobs, passes: []) until now + 30s
}

in Checking(checks) {
    on Approve(input) => defer(input, checks)

    on Pass(reply) =>
        match recordPass(checks, reply) {
            More(rest) => stay Checking(rest)
            Both(ready) => Awaiting(ready) until now + 24h replay fifo
        }

    on Fail(reply) => drain(recordFailure(checks, reply), Rejected(reply.reason))
    on Cancel => drain(checks.pending, Cancelled)
    on Due | TimedOut | UncertainCrash =>
        drain(checks.pending, Rejected(CheckTimeout))
}
```

What makes `Both` trustworthy? It can be constructed only from two positive results about **the jobs started for this request**. An empty list of pending jobs alone is insufficient. The set of pending jobs changes as each reply arrives.

```gamma
record Ready for intent {
    budget: Passed for intent.budgetJob
    compliance: Passed for intent.complianceJob
}

fn remove(jobs: Jobs, final: ClosedJob for a member of jobs)
    -> Jobs for (jobs.ids without final.job)

choice PassProgress for checks and reply {
    More owns Checking with
        pending = checks.pending without reply.job
        passes = checks.passes plus reply.evidence
        due = checks.due
        when pending is not empty

    Both owns Ready for checks.intent
        when checks.pending contains only reply.job
}
```

`intent.budgetJob` and `intent.complianceJob` name the two allocations attached to admission in the durable register. The caller cannot choose them. `recordPass` takes a current successful reply for a pending member and returns `PassProgress for checks and reply`. Its implementation closes the matching owner with `remove`, then either repackages the remaining jobs or constructs `Ready`. Failure closes its named job without manufacturing a pass. A stale claim or an unknown job cannot construct the input to either operation.

The proposed notation `for a member` conceals a useful amount of machinery. The validator supplies a job ID, a membership fact and final evidence for that **same** ID together. The checker needs a rule for set removal and a proof that the remaining owners are exactly the complement. That proof is a good candidate for a reusable library.

### Drain without losing the target

```gamma
fn drain(jobs: Jobs, target: NegativeOutcome)
    -> DrainResult for jobs and target
{
    match inspect(jobs) {
        Empty(none) => finish(none, target)
        Nonempty(live) => Draining(live, target)
            issuing CancelJob(job, timeout: 5s) for job in live
    }
}

in Draining(group) {
    on Drained(final) =>
        match inspect(remove(group.jobs, final)) {
            Empty(none) => finish(none, group.target)
            Nonempty(rest) => stay Draining(rest, group.target)
        }

    on TimedOut(job) | UncertainCrash(job) =>
        stay group issuing CancelJob(job, timeout: 5s)

    ignore Approve, Cancel
}
```

`inspect` transfers the set into exactly one branch. The empty case supplies the evidence and empty owner needed to finish. The nonempty case owns the original members. The command list borrows their IDs. `DrainResult` permits only the requested target on empty input, otherwise the same live jobs, the unchanged target and exactly one cancel per job. A type proving the count alone would permit cancelling one sibling twice.

### Approve, pay and reconcile

```gamma
in Awaiting(ready) {
    on Approve(input) =>
        match verify(ready.intent, input) {
            Invalid(reason) => stay ready audit InvalidApproval(reason)
            Valid(grant) => begin(ready, grant, now)
        }
    on Due => rejectExpired(ready)
    on Cancel => cancel(ready)
}

fn begin(ready: Ready, grant: Grant for ready.intent, now: BeforeExpiry for ready)
    -> FirstPayment for ready.intent with grant and cutoff now + 6d
{
    let order = open(ready, grant, now + 6d)
    return Paying(order, 1) issuing Pay(order, 1, timeout: 10s)
}

in Paying(payment) {
    on Paid(receipt) => settle(payment, receipt)
    on Refused(final) => reject(payment, final)
    on Expired => handOff(payment, Expired)
    on TimedOut | UncertainCrash | Unknown => lookup(payment)
    ignore Approve, Cancel
}

in Looking(payment) {
    on Found(receipt) => settle(payment, receipt)
    on Missing | TimedOut =>
        match nextWake(payment, now) {
            TooLate(owner) => handOff(owner, Expired)
            NoAttempts(owner) => handOff(owner, Exhausted)
            Available(wait) => Waiting(wait) until wait.wake
        }
    ignore Approve, Cancel
}
```

`BeforeExpiry` reflects the host's ordering rule. After both checks pass, early approvals replay in order. The first valid one consumes `ready`. An invalid one changes no deadline. `begin` fixes the original order and consumes the only right to open a payment. `lookup` schedules one five-second read against the same operation. `Payment` in these signatures covers an unresolved payment in the indicated phase. A refused payment requires `FinalRefusal for payment.order` covering every attempt.

Where do we see that time takes priority when attempts are also exhausted? In the choice returned by `nextWake`. Its implementation must supply the owner on every branch.

```gamma
choice NextWake for payment at now {
    let earliest = now + 5s
    TooLate owns payment when earliest >= payment.cutoff
    NoAttempts owns payment when earliest < payment.cutoff and payment.attempts == 5
    Available owns WaitingPayment for payment.order
        with attempts = payment.attempts and wake = earliest
        when earliest < payment.cutoff and payment.attempts < 5
}
```

The opening retry handler completes `Waiting`. It ignores new approvals and reports cancellation as too late. Matching positive evidence can settle even after expiry. If a worker dies after dispatch, recovery gives the next decision the old order in the uncertain phase. It cannot run `begin` again.

## The revealing case is the old receipt

In [R4](../../04-bench/payout-evolution.md), an old bank reply identifies the original operation by provider and key. The new wire format also echoes the request ID. Neither deserves a matching type just because the application happens to expect one.

**Deliberately faulty first draft.** See if you can spot where two individually genuine values might be mixed.

```gamma
fn decode(input: Bytes, expected: Order)
    -> Found(Receipt for expected) | Inconclusive
{
    match authenticate(input) {
        Invalid => return Inconclusive
        Old(provider, key, number) =>
            return bind(register.find(provider, key), number, expected)
        New(provider, key, request, number) =>
            if request == expected.request {
                return bind(register.find(provider, key), number, expected)
            }
            return Inconclusive
    }
}

fn bind(record: MaybeOrder, number: VerifiedNumber, expected: Order)
    -> Found(Receipt for expected) | Inconclusive
{
    match compare(record, expected) {
        Same(order) => return Found(receipt(order, number))
        Different | Absent => return Inconclusive
    }
}
```

There is a deliberate trap here. **Which reply supplied `number`?** An independently valid number from B could be passed with A's register record. A type checker should reject the body above if the constructor requires evidence about both. A constructor willing to stamp `expected` on an unrelated number would be a flaw in the trusted boundary. Here is the corrected form for the join.

```gamma
fn decode(input: Bytes, expected: Order)
    -> Found(Receipt for expected) | Inconclusive
{
    match authenticatePosting(input) {
        Invalid => return Inconclusive
        Old(posting) => return bind(posting, expected)
        New(posting) =>
            if posting.request == expected.request {
                return bind(posting, expected)
            }
            return Inconclusive
    }
}

fn bind(reply: AuthenticatedPosting, expected: Order)
    -> Found(Receipt for expected) | Inconclusive
{
    let original = register.find(reply.provider, reply.key)
    match compare(original, expected) {
        Same(binding) => return Found(receipt(reply, binding))
        Different | Absent => return Inconclusive
    }
}
```

Both decoders pass the whole authenticated posting, after checking any echoed request. `binding` certifies that **this posting's provider and key** identify `expected`. The constructor checks that exact link. A mismatched payout response becomes `Unknown`. An inconclusive lookup follows the miss policy. Both audit the discrepancy.

The result type still allows a decoder that always returns `Inconclusive`. Require a second theorem that every supported authentic matching old receipt is accepted with its original number. Preserve the old claim's decoder version, generation and provider binding during migration. For a renamed timer retain the due instant. For split checking states preserve the pass evidence, remaining job identities and inbox order. The [whole-protocol upgrade obligation](../gamma-payout-protocol.md#migration-itself-has-a-dependent-type) covers the rest.

## What a reviewer gains and loses

An ideal diagnostic would say “You have a genuine receipt for request B. This payment is for request A. Matching the amount 100 is insufficient.” If the checker has two unknown bindings it should report the missing comparison, without claiming they differ.

C's advantage is **reuse of a relationship**. Once the decoder returns a matching receipt, downstream functions can keep that fact through refactoring. Its main risk is hiding business policy in apparently harmless type definitions. The reader has to find `NextWake` to discover expiry priority and `DrainResult` to see the cancellation obligations. If a failed refactor exposes the raw proof terms from the earlier sketch, this language has failed its readability goal.

A dependent type constraining the result of one decision cannot make the worker run. [Progress and successful service](../protocol-core-decision.md#progress-needs-a-second-argument) still require independent temporal arguments.
