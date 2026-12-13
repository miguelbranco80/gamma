# A · Functions with checked contracts

[Compare the three designs](README.md) · [Read the public promise](../payout-contract.md)

**Design only.** Start with ordinary functions, records and branches. The distinctive feature is that a function can make a checkable statement about the state **and the work it schedules**. A call site must establish the input conditions. Every return path must establish the output conditions. This is a stronger proposed language than the [current compiler](../../compiler/README.md).

## Read a retry first

```gamma
on RetryDue(payment) {
    if now >= payment.cutoff {
        return handOff(payment, Expired)
    }
    return retry(payment, now)
}

fn retry(payment: WaitingPayment, now: Instant) -> Decision
    requires payment.wake <= now
    requires now < payment.cutoff
    requires payment.attempts < 5

    ensures next is Paying
    ensures next.operation == payment.operation
    ensures next.attempts == payment.attempts + 1
    ensures commands == [Pay(next.operation, next.attempts, timeout: 10s)]
{
    let next = Paying(payment.operation, payment.attempts + 1)
    issue Pay(next.operation, next.attempts, timeout: 10s)
    return enter next
}
```

Read the conditions as promises about a **successful decision**, before the bank runs. `payment` in the contract refers to the input snapshot. The body consumes the live waiting state, builds a replacement and returns its commands for atomic commit. The operation contains the frozen approval, amount, provider, key and cutoff. A deadline is read through that record.

Why can the caller invoke `retry`? The dispatcher supplies the actual current time and authenticates the matching due timer. The first branch eliminates expiry. The invariant below accounts for the fifth attempt. A direct call with a made-up clock is outside the handler interface.

```gamma
state WaitingPayment {
    operation: PaymentOrder
    attempts: Count
    wake: Instant
}
invariant WaitingPayment {
    1 <= attempts < 5
    wake < operation.cutoff
}
```

The checker owes this invariant at **every** entrance, including restoration and migration. Merely annotating `retry` would leave the caller's job undone. In a less repetitive form the postconditions could live in a separately reviewed interface and the application body could start at `let next`. Keep that interface available in review.

## What the author writes for the rest of payout

These excerpts share the [common host rules](README.md#what-all-three-get-for-free-in-the-sketches). A decision consumes the current state exactly once. Record reads borrow it. `stay` carries the original absolute timer. `enter` replaces it. `issue` adds a durable command. A handler has no direct network access.

### Start, correlate and drain

```gamma
on Admitted(intent) {
    let budget = startCheck(Budget, intent, timeout: 10s)
    let compliance = startCheck(Compliance, intent, timeout: 10s)
    return enter Checking([budget, compliance], passes: [])
           until now + 30s
}

in Checking(checks) {
    on Approve(input) { return defer(input, checks) }

    on Finished(reply) {
        match takeMatching(checks.pending, reply) {
            Unmatched(pending) => return stay checks with { pending }
            Matched(job, rest, result) => {
                close(job, result)
                if result.failed {
                    return drain(rest, Rejected(result.reason))
                }
                let passes = addPass(checks.passes, result)
                if rest.empty {
                    return awaitApproval(intent, passes, now + 24h)
                }
                return stay Checking(rest, passes)
            }
        }
    }

    on Cancel { return drain(checks.pending, Cancelled) }
    on Due | TimedOut | UncertainCrash {
        return drain(checks.pending, Rejected(CheckTimeout))
    }
}

fn drain(pending: Jobs, target: NegativeOutcome) -> Decision {
    if pending.empty { return finish(target) }
    for job in borrow pending {
        issue CancelJob(job.id, timeout: 5s)
    }
    return enter Draining(pending, target)
}

in Draining(group) {
    on Drained(reply) {
        match takeMatching(group.pending, reply) {
            Unmatched(pending) => return stay Draining(pending, group.target)
            Matched(job, rest, final) => {
                close(job, final)
                if rest.empty { return finish(group.target) }
                return stay Draining(rest, group.target)
            }
        }
    }

    on TimedOut(job) | UncertainCrash(job) {
        issue CancelJob(job.id, timeout: 5s)
        return stay group
    }
    ignore Approve, Cancel
}
```

`Jobs` holds live handles. Moving one out requires returning the others. An empty branch must consume the empty collection. A timeout borrows a job already checked against the current cancellation claim. It cannot close that job. A final reply can. A late cancel during a drain keeps the original target.

The dangerous helper is `takeMatching`. It consumes a collection and must return either the entire unchanged collection or exactly one matching live job and the remainder. A linear checker alone would accept returning the wrong member. Give the helper a separately checked contract.

```gamma
ensures Unmatched => returned.ids == input.ids
ensures Matched   => job.id == reply.jobId
                  and job.id in input.ids
                  and rest.ids == input.ids without job.id
                  and unchangedJobs(rest, input)
```

The result of `close` also checks final evidence for that job. The approval helper requires a valid pass from each named check for this intent. Counting two passes would allow two copies of the same result. An implementation can use an explicit identity check at the boundary, then ordinary equality reasoning in the handler. If a collection lemma exceeds the automatic checker, it remains a visible verification obligation.

### Authorize and make the first reservation

```gamma
in AwaitingApproval(ready) {
    on Approve(input) {
        match verify(ready.intent, input) {
            Invalid(reason) => {
                audit InvalidApproval(reason)
                return stay ready
            }
            Valid(grant) => {
                let order = open(ready, grant, cutoff: now + 6d)
                issue Pay(order, 1, timeout: 10s)
                return enter Paying(order, 1)
            }
        }
    }
    on Cancel { return finish(Cancelled) }
    on Due    { return finish(Rejected(ApprovalExpired)) }
}
```

On entering this phase, deferred approvals replay in durable order before fresh input. The first valid one consumes `ready`. Later approvals reach a phase that ignores them. `open` constructs a sealed order from the admitted intent and its reserved provider key. Neither a retry nor a migration has access to its constructor.

### Resolve, look up or keep responsibility

```gamma
in Paying(payment) {
    on Paid(receipt) {
        if matches(payment.operation, receipt) {
            return settle(payment, receipt)
        }
        audit WrongReceipt(receipt.id)
        return lookup(payment)
    }
    on Refused(final) { return rejectWithEvidence(payment, final) }
    on Unknown | TimedOut | UncertainCrash { return lookup(payment) }
    on Expired { return handOff(payment, Expired) }
    ignore Approve, Cancel
}

fn lookup(payment: Paying) -> Decision {
    issue Find(payment.operation.key, timeout: 5s)
    return enter Looking(payment.operation, payment.attempts)
}

in Looking(payment) {
    on Found(receipt) {
        if matches(payment.operation, receipt) {
            return settle(payment, receipt)
        }
        audit WrongReceipt(receipt.id)
        return inconclusive(payment, now)
    }
    on Missing | TimedOut { return inconclusive(payment, now) }
    ignore Approve, Cancel
}

fn inconclusive(payment: Looking, now: Instant) -> Decision {
    let wake = now + 5s
    if wake >= payment.cutoff { return handOff(payment, Expired) }
    if payment.attempts >= 5  { return handOff(payment, Exhausted) }
    return enter WaitingPayment(payment.operation, payment.attempts, wake)
           until wake
}
```

The opening handler consumes the timer in `WaitingPayment`. This phase also ignores late approvals and cancellation. Lookups can settle after expiry. Mutating calls cannot start then. `settle` requires an authenticated matching receipt. `rejectWithEvidence` requires an operation-wide refusal. `handOff` commits owner, evidence and outcome together. These conditions are part of the imported interfaces. The application gets no unrestricted `finish(Paid(...))` escape.

## Change the software while the bank is replying

The R4 exercise in the [release plan](../../04-bench/payout-evolution.md) changes the lookup representation. For illustration, old authenticated replies carry a provider-scoped key and receipt number. New ones also echo a request ID. Both must produce the same public result for an existing request. We assume an immutable register binding that key to the original operation.

```gamma
fn normalize(old: OldFound, pending: PaymentOrder) -> LookupResult
    ensures Found => matches(pending, result.receipt)
    ensures authenticMatch(old, pending) => Found
{
    let record = register.find(old.provider, old.key)
    if record == None or record.operation != pending {
        return Inconclusive
    }
    return Found(validateReceipt(record, old))
}
```

Here `OldFound` means the old wire decoder already authenticated the receipt. `authenticMatch` includes the original binding. A missing binding on a supported old record is a migration failure. The second postcondition prevents a decoder that throws every reply away. Proving it requires a register invariant. A record containing only an uncorrelated string cannot satisfy it by attaching the current request ID.

The migration itself copies the old decoder tag onto outstanding claims, retains claim generations, and maps a renamed timer to the same instant. It must preserve the old queue order and public status. Check its output against the new state invariants and the old protocol's obligations. A newly tightened precondition can break old rows even if every new constructor passes.

## What a code reviewer would see

| Edit | Expected feedback in this design |
|---|---|
| Reset `attempts` to 1 | Retry postcondition fails. Starting at 4, the successor must be 5. |
| Forget `rest` after one job fails | A live collection would be discarded. The checker demands transfer or proof of emptiness. |
| Remove the comparison before `settle` | The call lacks its matching-receipt precondition. If the comparison is hidden inside a checked library, the runtime validator must reject a mismatch. |
| Change five to fifty everywhere in the application | Local contracts may agree. The protected public limit still forbids a sixth reservation or call. |
| Keep returning `stay` on a valid approval | Resource use can be legal. The independent healthy-success requirement fails. |

**What A buys.** The branch a reviewer reads gives the actual next decision. A useful failure report can point to the caller and the missing condition. Ordinary functions support factoring and testing.

**What A costs.** The author may express the same idea in the body, the state invariant and the postcondition. The compiler must track facts through moves, collections and helper calls. If reviewers always have to expand five helpers to understand one line, the familiar syntax has saved little. The most interesting comparison is with [the earlier indexed design](../gamma-payout-protocol.md) when both must explain why a receipt belongs to a particular payment.
