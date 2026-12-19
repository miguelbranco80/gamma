# Gamma's core, from code to durable decisions

**Design and experiments · 13 December 2026.** Keep ordinary functions. Use a task for a sequence and a machine for overlapping inputs. Both compile to a table of decisions. Each decision says which input can run, who owns the work afterward, what gets saved and which commands may leave. The runtime commits that decision atomically. The model checker explores its possible orderings.

[Read the complete TLA+ modules and sample JSON rules](../04-bench/decision-models.md) or [run the compiler and experiments](../04-bench/decision-core.md#reproduce). The interpreter and TLC agreed on every reachable edge in these two finite programs. [The fault tests](../04-bench/decision-core.md#what-broke) explain why that agreement alone is insufficient.

**What runs today in the experiment** is the [short settlement task](#a-settlement-loop-that-ran), [Writer's classification function](#what-classify-means) and the [two explicit machine programs](#what-ran). The full application entry points are proposals. The experimental compiler supports only the fragments described below. The repository's [Rust compiler](../QUICKSTART.md) is unchanged.

## What I would write for payout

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

The application chooses the policy and the order. It has no bank credentials. `Payments.open` must join the actual check and approval records against the original caller, request, beneficiary, currency and amount. Identical submissions attach to one operation. A conflicting submission cannot replace it. See the [whole settlement loop](gamma-from-scratch.md#open-the-part-that-can-move-money) and [public promises](payout-contract.md).

| Source | Decisions the compiler and libraries owe us |
|---|---|
| `parallel` | Create two distinct jobs, bind both to this order, arm one deadline and record both commands together. |
| `checks.all` | On one success save evidence and keep the other job. On failure, cancellation or timeout request cancellation of outstanding jobs and drain before returning. An empty slot alone proves nothing. |
| `firstValid` | Start the deadline at the join. Reconsider queued approvals in admission order before yielding to a newer input. Preserve the deadline on an invalid approval. Expire at equality. |
| `open` | Check matching evidence, authorization and cancellation and acquire the unique payment in one commit. The earlier accepted cancellation wins. |
| `await Bank.attempt` inside `settle` | Reserve an attempt, persist a command, then guard issuance separately. Associate every response and timeout with that attempt. Save the original payment across lookup and sleep. |
| `return` or `?` | Account for every live job. A transfer to review must have a durable recipient. A terminal label alone is insufficient. |

The last successful check, a valid queued approval and opening the payment can be one externally indivisible decision. Exposing a scheduling point between them changes who wins a racing cancellation. The [replay experiment](../04-bench/payout-translation.md#where-a-shared-runtime-hides-mistakes) observed that difference.

### A settlement loop that ran

This is the **exact task input** to the small compiler. It starts after authorization. The payment module supplies `attempts`, `limit`, `now` and `cutoff`. The call to `attempt` reserves and issues under the module's cap and deadline. Here the bank can acknowledge or lose a reply, and lookup can find it or leave the outcome unknown. The full [library proposal](gamma-from-scratch.md#open-the-part-that-can-move-money) adds conclusive refusal and other cases.

```gamma
task settle(payment) {
    loop {
        if await Bank.attempt(payment) == Paid { return Paid(payment) }
        if await Bank.lookup(payment) == Found { return Paid(payment) }
        if attempts >= limit or now + 1 >= cutoff { return Review(payment) }
        await sleep(1)
    }
}
```

Focus on the last two lines of the loop. When lookup has no conclusive answer, the compiler splits at the `if`. One decision hands off to review. The other saves a wake time and records that this payment is sleeping. The next attempt can only be reserved after waking. The compiler uses the payment module's existing timer and dispatch rules. One tick is the model's retry delay.

```text
Unknown(g) while Looking
    require g matches the current attempt
    if the cap or next wake reaches its bound
        finish and emit Review(key)
    otherwise
        keep ownership in Sleeping and set wake to now + 1
```

Here is the generated TLA+ action for the second branch. The negated expression comes directly from the early return. An independent policy checks that the wake time and eligibility are right.

```tla
Unknown(g) ==
    /\ (payment = "Looking")
    /\ (g = attempts)
    /\ ~((attempts >= limit) \/ ((now + 1) >= cutoff))
    /\ payment' = "Sleeping"
    /\ wake' = (now + 1)
    /\ input' = <<"Unknown", g>>
    /\ out' = <<>>
    /\ UNCHANGED <<now, attempts, calls>>
```

[The explicit version](#payout-source) expresses the same guard positively. I compared every reachable state and edge from both versions. Changing `sleep(1)` to `sleep(2)` in the task made the independent model check fail.

## What I would write for Writer

Writer has to keep admitting work while storage answers earlier batches. I would write an explicit machine. In this design each session has at most one active batch. Different sessions can flush concurrently. Within a session new parts wait behind the current batch. Each part carries its own one-use reply handle. A batch preserves the order of all parts, including edits held in memory and reads omitted from the storage call.

```gamma
machine Writer uses Storage, Sessions {
    state Running {
        on Enqueue(part) {
            Sessions.queue(part)
            startReadyBatches()
        }

        on Storage.progress(batch, receipt) {
            batch.record(receipt)
        }

        on Cancel(session) {
            Sessions.stopAdmission(session)
            if let Some(batch) = Sessions.writing(session) {
                Storage.requestStop(batch)
            }
            Sessions.cancelQueued(session)
        }

        on Storage.closed(batch, report) {
            let results = classify(batch.parts, report)
            Sessions.finish(batch, results)
            startReadyBatches()
        }

        on Storage.uncertain(batch) {
            Storage.watch(batch)
        }
    }
}

step startReadyBatches() uses Sessions, Storage {
    for batch in Sessions.takeReady() {
        let writes = batch.storedParts()
        if writes.isEmpty() {
            let results = classify(batch.parts, FinalReport.noWrites())
            Sessions.finish(batch, results)
        } else {
            Storage.write(batch, writes)
        }
    }
}
```

Here `startReadyBatches` is a synchronous **decision helper**. It can propose work but cannot suspend or perform I/O inside a transaction. `fn` remains pure. Each offered batch is taken once, with a finite per-turn budget. Remaining ready sessions must retain a wakeup. A batch containing only held edits and reads completes locally through the same ordering rule. A failure stops that session's suffix. Cancellation of a queued part and final evidence for an already dispatched part are different events.

In the handler `batch` is the actual saved batch selected by the runtime from a verified operation and generation. The storage service never chooses the list of callers. A progress report advances durable evidence. Only a final report covering the operation closes the batch. An uncertain outcome changes who is watching the original write. It cannot justify resubmitting the bytes under a new identity.

### What classify means

The [new verification design](verification-core/pi-writer.md) compares this experimental rule with the original Pi outcomes and sketches an induction over arbitrary batch lengths.

For this experiment I chose the following policy, inspired by the [two Pi Writer failures](https://github.com/miguelbranco80/sloppy-pi-proofs/blob/68a654d/03-experiments/01-writer-group-commit/report.md). These choices include a new rule for how to report a confirmed write when its enclosing call subsequently rejects. They are not a claim about all of Pi's semantics.

The following function ran in the experiment. Its input contains the original ordered parts and evidence for the stored subsequence. Each result goes to the caller at the same position.

```gamma
fn classify(parts: List<Part>, report: FinalReport) -> List<Result> {
    var results = []
    var stopped = false

    for part in parts {
        if part.isWrite and report.confirmed(part.id) {
            if report.rejected {
                results.push(StoredError)
                stopped = true
            } else {
                results.push(Stored)
            }
        } else if stopped {
            results.push(Blocked)
        } else if part.isWrite {
            results.push(Refused)
            stopped = true
        } else {
            results.push(if part.isRead { Read } else { Published })
        }
    }
    return results
}
```

In this design, an accepted final report is a trusted, complete storage prefix plus an outcome. A contradictory or incomplete report is quarantined with the job still owned. `StoredError` records a durable write **and** an error to its caller. An already durable second write stays visible even if an intervening held edit must be blocked. A read before failure keeps its own result. The example classifies reads, without computing their values. The [earlier arithmetic study](../04-bench/writer-module.md) covers read values under a narrower refusal policy.

Take two independent sessions. Each admitted **held edit, read, write, held edit, write**. Only the two writes went to storage. Session 22 finishes first. Session 11 has been cancelled and is draining.

| Owner | Final storage evidence | Five caller results in admission order |
|---|---|---|
| 22 | One confirmed write, next refused | Published, Read, Stored, Published, Refused |
| 11 | One confirmed write, call then rejected | Published, Read, StoredError, Blocked, Blocked |

Both have the same number of receipts. Using that number alone is a bug. Checking the number of results alone would miss exchanging the rows.

### From a function to a Writer decision

The small compiler parses `classify`, evaluates it for the six possible final reports of this batch shape, then builds one conditional expression per caller position. Here is part of the generated decision for the held edit between writes.

```text
slot 4 ← Blocked if rejected
         otherwise Published if the first write was confirmed
         otherwise Blocked
```

Inside the generated TLA+ action the corresponding line is

```tla
    LET middle == (IF rejected THEN "Blocked" ELSE (IF (n >= 1) THEN "Published" ELSE "Blocked")) IN
```

The rest of the action checks the batch and generation, closes that batch and emits all five results. The [explicit version](#writer-through-the-core) uses different expressions. Its reachable graph was identical. This specialization is useful for checking scheduling. It loses distinctions outside the chosen input shape.

I tried allowing a read after an earlier failure. The specialized program stayed identical. Its only read was **before** either write. The edit changed 11,655 of 20,776 cases in a separate check of the function. [The smallest witness and the experiment](../04-bench/decision-core.md#what-the-source-translation-can-miss) explain why I would check the pure function separately.

## The common core

A stored instance contains a schema version, the durable variables and a table of owned jobs. Each job has a stable identity, immutable owner and intent, current wait, attempt or subscription generation, and any evidence collected so far. The store also maintains ordered inputs, deadlines, the outgoing command log and previously committed responses.

```text
decide(saved, recorded input)
    select a rule and check its guard
    read old values and compute pure local values
    describe the next owner of each affected job
    propose field updates and an ordered list of commands

commit(expected version, input identity, decision)
    atomically consume the input, apply the updates, record responses
    and enqueue commands, or change nothing
```

All expressions on the right read the **old** snapshot. Later expressions may use named local calculations. Two writes to the same slot are invalid. Unmentioned slots survive. Each rule terminates before the next external event can run. A command is a value. Actual transport, acknowledgments and time advancement are separate steps. No database transaction spans an `await`.

| Operation | Meaning |
|---|---|
| Start | Allocate a fresh identity, capture owner and immutable arguments, create a waiting obligation and command together. The small models use preallocated slots. |
| Keep | Borrow one live job and update evidence without changing who must finish it. |
| Move | Transfer the same obligation to another wait or an identified recipient. Requesting cancellation moves it to draining. |
| Finish | Consume it once with evidence allowed for this operation and record the correct caller outcomes. |
| Emit | Append an authorized command to this decision's sequence. Identical commands remain distinct. |
| Suspend | Store the wait and every live value needed to resume. A transaction ends at a suspension that truly needs outside input. |

The checker must reject copies, silent drops, raw overwrites and unauthorized commands. For each identity, incoming work plus fresh starts must be partitioned into work still owned, work transferred to another durable owner and work discharged by matching evidence. A dynamic collection needs checked insert, take and partition operations. Matching counts cannot prove this partition. Finishing an entire batch additionally requires a one-to-one mapping from original caller positions to recorded outcomes.

The store validates dynamic joins. A reply needs an authenticated association with the submitted command, owner and generation. Duplicate and stale deliveries cannot take a new job. If the input is valid but no rule applies, report an uncovered input. Contradictory evidence must preserve the job and surface an error. A program cannot simply label a difficult input stale. An accepted input with two enabled rules is ambiguous. For external nondeterminism use distinct recorded inputs.

### How to recover or upgrade

Keep the immutable owner map, operation identity, evidence, original timer and ordered queue across reopen. Replace a lost subscription by incrementing its generation and watching the same operation. A delayed acknowledgment from an older generation can trigger investigation but cannot settle the newer job directly. Require the storage service to replay a definitive report to the new watcher. If unavailable, leave recovery outstanding or transfer it to a durable case.

In the [SQLite experiment](../04-bench/decision-core.md#what-happened-outside-the-model) a late completion for the old watcher of batch A settled batch B because B still had that generation. A generation is meaningful only within a particular operation. Validate the original operation, route and generation together before consuming the event. Keep the accepted envelope independent of the decoded route. Check the actual stored command against the decision, including its recipient.

An upgrade maps each live job and the facts needed to answer it. Changing the representation of the waiting point is acceptable if the observable obligations survive. A migration that exchanges equally shaped callers must fail. Keep the old version available when the new representation cannot establish this. The [earlier translation failure](../04-bench/payout-translation.md#the-retry-that-broke-translation) is why the compiler must compute what lives across a wait.

## What ran

The following two blocks are the exact experimental machine sources. Both feed one small parser, type and permission checks, one JSON decision table format, an interpreter and a TLA+ exporter. The surrounding application sketches above use a richer language. This probe takes bounded instances and hand-written event signatures. It checks one owner location per reaction and the permitted shape of a command. It cannot prove the authenticity of evidence, infer arbitrary lifetimes or prevent every incorrect result.

### Payout source

We start just after opening one payment. One tick represents the retry delay. The artificial cutoff at seven ticks lets us cross the boundary before or after the fifth attempt. `Issue` models the last local decision to issue. It emits a command. Actual receipt at the bank is outside this model.

```gamma
machine Payout
let key = 41
let amount = 100
let limit = 5
let cutoff = 7
owned payment = "Ready"
var now = 0
var attempts = 0
var wake = 0
var calls = 0
correlate g with attempts

on Tick when now < cutoff {
    now = now + 1
}
on Reserve when attempts < limit and now < cutoff {
    move payment from Ready to Queued
    attempts = attempts + 1
}
on Issue when now < cutoff {
    move payment from Queued to Sent
    calls = calls + 1
    emit Pay(key, amount, attempts, now)
}
on Ack(g) {
    finish payment from Sent
    emit Paid(key)
}
on Lost(g) {
    move payment from Sent to Looking
    emit Lookup(key, attempts)
}
on Found(g) {
    finish payment from Looking
    emit Paid(key)
}
on Unknown(g) when attempts < limit and now + 1 < cutoff {
    move payment from Looking to Sleeping
    wake = now + 1
}
on Unknown(g) when (attempts >= limit or now + 1 >= cutoff) {
    finish payment from Looking
    emit Review(key)
}
on Wake when now >= wake and now < cutoff {
    move payment from Sleeping to Ready
}
on Expire when now >= cutoff {
    finish payment from Sleeping
    emit Review(key)
}
on Expire when now >= cutoff {
    finish payment from Ready
    emit Review(key)
}
on Expire when now >= cutoff {
    finish payment from Queued
    emit Review(key)
}
```

### Payout through the core

On the first lost reply, the input is `Lost(1)`. In the saved record `payment = Sent` and `attempts = 1`. The normalized decision, shown without the expression type annotations, is below.

```text
input    Lost(g)
require  payment = Sent, g = attempts
write    payment ← Looking
append   Lookup(key, attempts)
keep     now, attempts, wake, calls
```

The generation comparison comes from `correlate`. An earlier version let a delayed timeout for attempt one interrupt attempt two. Here that old event has no effect. In the generated TLA+, a prime denotes the value after the decision. `input` and `out` show the most recent transition to an independent observer.

```tla
Lost(g) ==
    /\ (payment = "Sent")
    /\ (g = attempts)
    /\ payment' = "Looking"
    /\ input' = <<"Lost", g>>
    /\ out' = <<<<"Lookup", key, attempts>>>>
    /\ UNCHANGED <<now, attempts, wake, calls>>
```

### Writer source

For the finite experiment, two slots stand for independent batches of the same operation. Each has its own caller vector, identified by 11 or 22. Both have the five parts above. `b` is a slot, `g` the subscription generation, `n` an authoritative cumulative prefix from zero to two. The verifying adapter that would bind these to a real incoming message is outside the model. The two slots are never recycled.

```gamma
machine Writer
let owners = [11, 22]
owned job = ["Idle", "Idle"]
var generation = [1, 1]
var prefix = [0, 0]
correlate g with generation[b]

on Admit(b) {
    move job[b] from Idle to Writing
    emit Write(b, generation[b])
}
on Receipt(b, g, n) when n > prefix[b] {
    keep job[b] in Writing or Draining
    prefix[b] = n
}
on Cancel(b) {
    move job[b] from Writing to Draining
    emit Stop(b, generation[b])
}
on Recover(b) when generation[b] == 1 {
    keep job[b] in Writing or Draining
    generation[b] = generation[b] + 1
    emit Watch(b, generation[b] + 1)
}
on Closed(b, g, n, rejected) when n >= prefix[b] {
    finish job[b] from Writing or Draining
    prefix[b] = n
    let stored = "StoredError" if rejected else "Stored"
    let first = stored if n >= 1 else "Refused"
    let middle = "Published" if n >= 1 and not rejected else "Blocked"
    let second = stored if n == 2 else ("Refused" if middle == "Published" else "Blocked")
    emit Answers(owners[b], "Published", "Read", first, middle, second)
}
```

### Writer through the core

After cancelling slot 1, assume the writer reopens and replaces its watcher. `Recover(1)` leaves slot 2 untouched, moves the generation from 1 to 2 and emits `Watch(1, 2)`. An old `Closed(1, 1, 1, true)` cannot settle it. The matching `Closed(1, 2, 1, true)` produces this concrete decision.

```text
input    Closed(1, 2, 1, true)
require  job[1] is Writing or Draining, generation[1] = 2, prefix[1] <= 1
write    job[1] ← Closed, prefix[1] ← 1
append   Answers(11, Published, Read, StoredError, Blocked, Blocked)
keep     generations, slot 2
```

This is the generated action. `EXCEPT` replaces one entry while keeping the rest. Each action is an atomic change to the modeled variables.

```tla
Closed(b, g, n, rejected) ==
    LET stored == (IF rejected THEN "StoredError" ELSE "Stored") IN
    LET first == (IF (n >= 1) THEN stored ELSE "Refused") IN
    LET middle == (IF ((n >= 1) /\ ~rejected) THEN "Published" ELSE "Blocked") IN
    LET second == (IF (n = 2) THEN stored ELSE (IF (middle = "Published") THEN "Refused" ELSE "Blocked")) IN
    /\ ((job[b] = "Writing") \/ (job[b] = "Draining"))
    /\ (g = generation[b])
    /\ (n >= prefix[b])
    /\ job' = [job EXCEPT ![b] = "Closed"]
    /\ prefix' = [prefix EXCEPT ![b] = n]
    /\ input' = <<"Closed", b, g, n, rejected>>
    /\ out' = <<<<"Answers", owners[b], "Published", "Read", first, middle, second>>>>
    /\ UNCHANGED <<generation>>
```

### What CI should ask

For each source rule the exporter builds an action. `Next` chooses among all admitted events in the test domain. `Spec` allows stuttering and uses weak fairness on the combined next step. These examples have bounded progress. They assume that when some step stays possible, steps continue to happen. A real service with an unlimited supply of unrelated requests needs explicit fairness for individual pending jobs.

I would require three independent questions for each release.

1. **What can happen?** Check permitted effects, the time of issuance, identity, receipt order, and who gets which answer.
2. **What must remain possible?** In each waiting state, test that the full `Next` relation can accept the required inputs. A rule that exists but is unreachable through `Next` cannot help a waiting caller.
3. **What must eventually happen?** Check progress under stated delivery and fairness assumptions. A future timeout alone cannot establish that a healthy payment can succeed.

Then compare the model with execution and separately inspect what crossed the adapter boundary. The [verification design](gamma-verification.md) discusses reusable proof targets. No Lean proof or production CI gate is claimed here.
