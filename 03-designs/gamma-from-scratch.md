# Gamma from scratch

**Design proposal · 13 December 2026.** This is how I would design the language if we build it. The examples are proposed executable source. The current compiler cannot run them. The [implemented language](../QUICKSTART.md), [evidence for the choice](safe-changes.md) and [working verification experiment](../04-bench/proof-to-outbox.md) are separate.

[The decision core](decision-core.md) now spells out what both application styles require and shows two bounded machine programs executed by a separate experimental compiler.

I would make Gamma a small, statically checked language for software that must keep promises across changes. Most code would be ordinary functions. A module can hide how a value is made. A function can only use the outside operations it has been given. Starting work creates a responsibility that survives interruption.

The first question for a reviewer should be *what could this edit cause to happen?* Reading the signature and the body should get them most of the way there.

## Start with a function

```gamma
record Split {
    merchant: Cents
    platform: Cents
}

fn split(total: Cents, fee: Cents) -> Result<Split, FeeTooLarge> {
    if fee > total {
        return Err(FeeTooLarge)
    }

    return Ok(Split {
        merchant: total - fee,
        platform: fee
    })
}
```

A `fn` is pure. Values are immutable by default. `Cents` is a distinct nonnegative integer type with an explicit representation limit. Arithmetic is checked, a conversion can fail and money never passes through a floating-point representation. Here the branch establishes that subtraction is safe. No clock, database, network, logging or implicit global context is available. Mutable local bindings are allowed when they cannot escape.

A separate rule says that on success merchant and platform shares sum to the input, the platform receives exactly the requested fee, and every allowed fee succeeds. That last part catches an implementation which always returns an error. Only the `if` decides what happens at runtime. The arithmetic proof runs during verification.

One could express the same rule in a dependent type. I would let the checker use facts about values internally and keep this everyday function signature.

## Write the payout

Imagine the application has accepted an order. Its stored identity includes the caller, request ID, beneficiary, amount and currency. Each service must see the same order. The caller can submit an approval while the checks are running.

```gamma
task payout(order: Order) -> PayoutResult
    uses Budget, Compliance, Approvals, Payments {
    let checks = parallel {
        budget     = Budget.check(order)
        compliance = Compliance.check(order)
    }

    let passed = (await checks.all(within: 30s))?
    let approval = (await Approvals.firstValid(order, within: 24h))?

    let payment = Payments.open(order, passed, approval)?
    return await Payments.settle(payment)
}
```

Read this as an implementation. Start two jobs, wait for both to pass, wait for a valid approval, open one payment and follow it to an outcome. The body is the code that runs. The person editing this file has no low-level bank client, editable retry arguments or way to manufacture a successful check.

The short example relies on precise behavior.

- **`task`** permits only the operations after `uses`. The deployment supplies restricted interfaces. An import alone grants no authority. A task can give a callee a subset. An application with a raw network or database escape would defeat this rule.
- **`parallel`** starts both jobs as one durable decision. The runtime records their identities, owners, intended inputs and outgoing commands before delivery. The compiler creates the responsibility to account for them. There is no separate line a programmer must remember to write to track a send.
- **`await`** can suspend. The current transaction ends before waiting. Local values needed afterward must have a checked durable representation. A wait can resume only from a correlated event or a recorded decision such as expiry.
- **`?`** is ordinary early return. `PayoutResult` abbreviates `Result<Receipt, Stop>`. A step returning `Err(stop)` returns that result to the caller. A step returning `Ok(value)` supplies the value. Early return is illegal if it would abandon work. A timeout or lost bank reply alone cannot produce a final rejection.
- **`checks.all`** owns the jobs until both pass or outstanding jobs have been drained. On first failure, timeout or accepted cancellation, it requests cancellation of each live sibling and waits for final evidence. If draining stalls, the work remains visibly outstanding. A negative answer cannot erase it.
- **`Approvals.firstValid`** reads the durable inbox in acceptance order, including early approvals. A bad approval never resets the deadline. Expiry wins at equality even when the timer is delivered late. Both deadlines use recorded instants. The 24 hours start at the successful join.
- **`Payments.open`** is a local atomic operation. It checks the exact order, both successes, approval, scope, current authorization and cancellation. It creates or resolves the one durable operation for the caller's request. A conflicting intent fails. A repeated identical request joins existing work. An accepted cancellation wins before this commit. Later requests to cancel return the already-started status.

The 30 seconds and 24 hours are application choices. The [independent payout policy](payout-contract.md) can reject unintended changes to them. The example extends the benchmark's identity with beneficiary and currency. A caller reference that is promised to round-trip also belongs in the durable schema and approval evidence. It must survive an upgrade and may never be inferred from a bank key.

## Open the part that can move money

The application above calls a library implemented in the same language. Here is the part of that library a reviewer should inspect when retry policy changes.

```gamma
task settle(first: Payment) -> PayoutResult
    uses Bank, Clock, Review {
    var current = first

    loop {
        if current.attempts >= 5 or Clock.now() >= current.cutoff {
            return Review.take(current)
        }

        match await Bank.attempt(current, timeout: 10s) {
            Paid(receipt)       => return Ok(receipt)
            FinalRefusal(proof) => return Err(Rejected(proof))
            Uncertain(pending)  => current = pending
            Expired(pending)    => return Review.take(pending)
        }

        match await Bank.lookup(current, timeout: 5s) {
            Paid(receipt)       => return Ok(receipt)
            FinalRefusal(proof) => return Err(Rejected(proof))
            Unknown(pending)    => current = pending
        }

        if current.attempts >= 5 or Clock.now() + 5s >= current.cutoff {
            return Review.take(current)
        }
        await Clock.sleep(5s)
    }
}
```

`Payment` is an **owned** value. Reading its counters borrows it. Passing it to `attempt` transfers the one live responsibility. A conclusive reply discharges it. An inconclusive reply returns ownership. The assignment to `current` fills the now-empty binding. Returning while the binding still owns an unresolved payment is a compile error. A handoff consumes it only when an identified review case has durably accepted it and automatic issuance is disabled. If that commit fails, ownership stays with the task.

The retry loop is deliberately visible. The fifth attempt still gets a lookup after an ambiguous response. A missing record is insufficient evidence of nonpayment. A final refusal must cover the entire operation including delayed attempts. Without that evidence the provider interface returns `Unknown`. The hard limit and cutoff are independently enforced by the component that issues calls, even when the loop is edited incorrectly.

The adapter receives one operation. Its key, amount, beneficiary and cutoff are fixed when it opens. There is no `retry(amount, key)`. Reserving an attempt durably increments the count before issuance. A crash can consume an attempt. Recovery looks up the original operation before the next reservation. An expired queued command cannot be issued. A deadline recheck must be coupled to actual issuance to cover a local pause. Sampling the clock before a potentially delayed call leaves a gap. Only an explicit provider agreement can enforce an acceptance deadline after network delay.

These examples intentionally separate *requesting* a payment, *issuing* a call, and *observing a settlement*. Five local attempts and at most one remote posting are different claims.

## What a compiler error should say

Suppose an agent edits the uncertain branch to return a rejection.

```text
Cannot reject order 7 here.

The bank may already have paid. This branch still owns pending.
Look up the payment or transfer it to review.
The responsibility was created by Payments.open and returned by Bank.attempt.
```

This is an illustrative diagnostic. A real compiler would name source locations and the variable, without including live customer data. Another example is giving `Payments.open` an approval for a second order of the same amount. When the compiler knows the origins differ, reject the call. When they arrived independently from storage, require a checked join that either produces matched evidence or returns an explicit failure. An unchecked cast cannot stand in for that join.

## What is built in and what is library code?

| Layer | Responsibilities |
|---|---|
| Language | Records, variants, pattern matching, pure functions, modules with private constructors, explicit external operations, ownership, structured tasks and checked suspension. No arbitrary foreign calls in the checked subset. |
| Libraries | Money, check groups, approval policies, payment attempts, timeout handling, reconciliation and review. The domain owns those decisions. |
| Durable runtime | Commit a step and its outgoing work atomically. Correlate replies, reject stale generations, preserve queue order, retain obligation identity, record time and enforce the last local dispatch check. |
| Host and deployment | Authenticate inputs, enforce actual privilege boundaries, protect keys and storage, verify provider responses and deliver exactly the authorized command to the transport. |
| Independent policy | Describe allowed outcomes and required successes in terms of public observations. Specify what must survive upgrades. |

An opaque constructor stops ordinary code manufacturing evidence. It cannot authenticate data loaded from a database. A linear value prevents a path silently discarding a responsibility. It cannot guarantee a worker will run or tell whether a bank posted twice. Those distinctions drive [the CI design](gamma-verification.md).

## What happens to state machines?

I would keep the [existing machine notation over the new checked operations](machines-and-tasks.md). The [translation experiment](../04-bench/payout-translation.md) changed how I would stage the work. Start with the existing parser, make each durable decision inspectable, then add `await` for sequential code. Both forms must account for the same jobs, deadlines and queued inputs. Writer can keep explicit handlers and a map of outstanding jobs. Removal, cancellation, restart and handoff must account for every owned entry.

For a suspended payout I want a review tool to show something like this.

```text
Waiting for compliance on order 7
  Budget passed for this order
  Compliance job C9 belongs to this order
  Original check deadline 10:30:00
  Two queued approvals, in order
  No payment opened
  On cancel, drain C9 before acknowledging cancellation
```

That view is a projection of durable facts. Labels can be generated. A published suspension point needs a stable identity or an explicit mapping across releases. Statement positions and compiler-generated local names are inadequate identifiers. A change must account for timers, pending commands, replies, queued approvals, partially consumed groups and the external client schema. Old work may finish under the old version if it cannot be safely migrated. If neither route is supported, deployment must refuse to strand it.

The [matched experiments](../04-bench/handlers-and-replay.md) justify exposing the owner map. They do not tell us which editor syntax people understand faster.

## What I would implement first

Keep the current compiler and SQLite runner as controls. Build the smallest version that can represent a calculation, a pair of concurrent checks and one payment with a lost acknowledgment. Interpret a typed representation of each committed step before adding a second production backend. Require an independent check of what the recipient observes. Then try the same mechanisms on overlapping Writer batches, where two equally plausible receipts can belong to different callers.

I would defer unrestricted dependent types, a bespoke theorem prover and distributed execution. Machines and tasks would use one runtime. The [agent trial](../04-bench/agent-maintenance.md) makes the decision conditional. If a library and focused checker can enforce these boundaries with comparable coverage and less human work, use them.
