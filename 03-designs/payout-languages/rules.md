# B · A language of transition rules

[Compare the three designs](README.md) · [Read the public promise](../payout-contract.md)

**Design only.** A program is a collection of answers to “given this situation and this event, what changes?” Each answer describes one atomic decision. The compiler must establish that exactly one answer applies. Authors can read the rules in any order.

## Read a retry first

```gamma
Waiting + RetryDue
    now >= cutoff -> Review(Expired)

    now < cutoff and attempts < 5 -> Paying
        keep operation
        attempts += 1
        issue Pay(operation, attempts, timeout: 10s)
```

Did that pay attempt four or five? A reader should never have to guess. In this design all guards and right-hand sides read the **old** record. Commands read the **new** record. Expanding the last row makes that distinction visible.

```gamma
Waiting + RetryDue
    now < cutoff and attempts < 5 -> Paying
        keep operation
        attempts = old.attempts + 1
        issue Pay(next.operation, next.attempts, timeout: 10s)
```

The short form at the top is a candidate for removal if readers disagree about the number. The rest of this sketch uses the full form. A waiting record with five attempts is invalid. If the author forgets that condition on the state declaration, the first table has a hole at five before expiry. A useful compiler would exhibit that input.

### How to read a rule

- The left side names a state and an authenticated event. Indented rows are alternatives. A true row with no competitors may omit its guard. `otherwise` means the complement of the other cases in that group.
- A row consumes the old frame and constructs the named destination. Every destination field must be supplied, preserved with `keep` or fixed by the destination declaration. An omitted live job is an error. `same` preserves everything, including the original timer.
- All assignments are simultaneous. `issue` adds an outbox command to the same commit. `audit` records a decision. `after` and `until` install durable timers. No action runs on merely entering a state through migration.
- A repeated name in a pattern requires equality. An unmatched current reply needs an explicit disposition. The common dispatcher filters stale claims and delivers the applicable deadline before a competing event. Within a group there is no “first match wins”.
- The author may use pure predicates and collection operations. For overlapping or incomplete predicates the checker needs a counterexample, a proof that the combination is impossible, or an unresolved diagnostic. Silently choosing source order would change the language.

## Payout as a set of cases

To keep the tables short, every active frame carries the admitted intent. The order contains the authorized amount, provider, key, grant and cutoff. `cutoff` abbreviates `operation.cutoff`. An immutable request identity and the ordered inbox travel with the frame. Other data are listed explicitly.

### Begin and check

```gamma
Submitted + Admitted
    -> Checking
        pending = newJobs(intent, [Budget, Compliance])
        passes = {}
        due = now + 30s
        issue Run(job, timeout: 10s) for job in next.pending
        until next.due

Checking + Approve(input)
    -> same
        defer input fifo

Checking + Pass(job, evidence)
    let rest = pending without job
    let passed = passes plus evidence

    rest is empty -> Awaiting
        close job with evidence
        checks = passed
        due = now + 24h
        until next.due
        replay fifo

    rest is not empty -> Checking
        close job with evidence
        pending = rest
        passes = passed
        keep due and timer

Checking + Fail(job, evidence)
    -> drain(pending without job, Rejected(evidence.reason))
        close job with evidence

Checking + Cancel
    -> drain(pending, Cancelled)

Checking + Due | TimedOut | UncertainCrash
    -> drain(pending, Rejected(CheckTimeout))
```

`Pass` and `Fail` require final evidence for a member of the current pending set. Unauthenticated inputs cannot be promoted to these events. A malformed check reply leaves its claim to time out. Two copies of one pass cannot fill both roles. The rule declaring entry to `Awaiting` also requires pass evidence for each check kind on this intent.

### Share the cancellation decision

```gamma
cases drain(jobs, target)
    jobs is empty -> finish(target)
    jobs is not empty -> Draining
        pending = jobs
        result = target
        issue CancelJob(job, timeout: 5s) for job in next.pending

Draining + Drained(job, final)
    let rest = pending without job

    rest is empty -> finish(result)
        close job with final

    rest is not empty -> Draining
        close job with final
        pending = rest
        keep result

Draining + TimedOut(job) | UncertainCrash(job)
    -> same
        issue CancelJob(job, timeout: 5s)

Draining + Approve | Cancel -> same
```

`cases` names a finite group of alternatives. Expand it at each use, carrying the caller's actions into the selected row. It cannot call itself or perform work between rows. This is how a failure can retire one job and cancel its remaining sibling in the same commit. Each outstanding cancel must still address the very same job after timeout. A matched confirmation closes one job. It does not resend all the other cancellations.

This is a real language choice. Without reusable groups, the two cases in `drain` recur for every cause. With unrestricted groups, reading a table starts to require following a call graph. Require an expanded view showing the complete result for a selected input.

### Select the first eligible approval

```gamma
Awaiting + Approve(input)
    match verify(intent, input)
    Invalid(reason) -> same
        audit InvalidApproval(reason)

    Valid(grant) -> Paying
        operation = open(intent, checks, grant, cutoff: now + 6d)
        attempts = 1
        issue Pay(next.operation, next.attempts, timeout: 10s)

Awaiting + Cancel -> Cancelled
Awaiting + Due    -> Rejected(ApprovalExpired)

Paying, Looking, Waiting + Cancel | Approve -> same
```

`replay fifo` feeds one input at a time to the **current** state within the transition transaction. It does not select all valid approvals in parallel. After the first valid one, subsequent approvals reach `Paying`. An invalid input retains the absolute due instant. `Due` wins a tie with an arriving approval. Late cancellations are acknowledged as too late.

### Account for uncertainty and expiry

```gamma
Paying(operation) + Paid(receipt for operation)
    -> Paid(receipt)

Paying(operation) + Refused(final for operation)
    -> Rejected(final.reason)

Paying + Unknown | TimedOut | UncertainCrash | WrongReceipt
    -> Looking
        keep operation, attempts
        issue Find(next.operation.key, timeout: 5s)

Paying + Expired -> Review(Expired)

Looking(operation) + Found(receipt for operation)
    -> Paid(receipt)

Looking + Missing | TimedOut | WrongReceipt
    let earliest = now + 5s

    earliest >= cutoff -> Review(Expired)
    earliest < cutoff and attempts == 5 -> Review(Exhausted)
    earliest < cutoff and attempts < 5 -> Waiting
        keep operation, attempts
        wake = earliest
        until next.wake

state Waiting requires 1 <= attempts < 5 and wake < cutoff

Waiting + RetryDue
    now >= cutoff -> Review(Expired)
    now < cutoff and attempts < 5 -> Paying
        keep operation
        attempts = old.attempts + 1
        issue Pay(next.operation, next.attempts, timeout: 10s)
```

`receipt for operation` is a join on the actual provider and immutable operation binding. A verified receipt for another operation becomes `WrongReceipt` and is audited. A final refusal must cover all earlier attempts. A credential error for this attempt becomes `Unknown`. Matching evidence can still settle after cutoff. The cutoff guards new work.

`Review` abbreviates a transfer specified once for all incoming rows. It commits the original order, attempts, reason and evidence to a uniquely owned case, retires all payment authority and reports `NeedsReconciliation(caseId)`. The expansion must be visible. A terminal state containing a string cannot stand in for the transfer.

## What the compiler would show

For a read timeout after the fifth reservation, one tempting edit is to simplify the first two rows.

```gamma
earliest >= cutoff -> Review(Expired)
attempts == 5  -> Review(Exhausted)
```

Both rows apply to the same input. For example, the lookup times out at 09:59:58, the next wake would be 10:00:03, the cutoff is 10:00:00 and the counter is five. The offered reasons differ. The original rows make expiry take precedence explicitly. If the reason has no public or operational significance, merge the conditions into a single row.

This diagnostic is B's main advantage. In A, the order of two `if` statements silently makes the choice. In C, a helper deciding which alternative to return can make it just as silently. B forces the author to resolve it. A compiler can only check overlap against the facts it has about the predicates.

## Change the software while the bank is replying

For [R4](../../04-bench/payout-evolution.md), the old reply has a provider, operation key and receipt number. The new reply adds the request ID. Both use the immutable register. Authentication precedes these rules.

```gamma
LookupClaim(order) + OldFound(provider, key, number)
    register[provider, key] == order -> Found(bind(number, order))
    otherwise -> WrongReceipt

LookupClaim(order) + NewFound(provider, key, request, number)
    register[provider, key] == order and request == order.request
        -> Found(bind(number, order))
    otherwise -> WrongReceipt
```

A missing register binding makes the equality false. An upgrade requiring that binding on an existing operation must flag its absence before moving the instance. A locally exhaustive table could still map **every** old reply to `WrongReceipt`. Compatibility requires a successful old reply to yield the same outcome after translation.

For a state split, translate each old active job and its evidence, retain absolute timers, ordered input and claims with their wire version. Check that every pending kind has an applicable handling rule in the destination. A newly introduced `otherwise -> same` can satisfy coverage and strand old work. Pair that check with the old-client trace and a progress argument.

## What a reviewer gains and loses

The most useful view is the full set of alternatives for one event. The weakest view is a short rule with a long list of implicit consequences. A review of `Review(Expired)` must let a reader discover exactly where ownership moves.

As a test of composition, add a third check. The two pending-set cases survive intact if the starting set and required pass set change together. Add a check that must begin only after budget passes and the picture changes. Rules for starting it, cancellation before start, admission to approval and migration of partial work must now agree. If those rules spread across unrelated tables, B loses the local clarity it offered for retries.

Even perfect coverage says nothing about whether a bank eventually responds. A complete rule set can cycle forever. The [public progress and healthy-success tests](../payout-contract.md) remain separate.
