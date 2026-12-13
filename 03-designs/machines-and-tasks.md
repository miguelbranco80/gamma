# Could the old machines be syntax sugar?

**Yes, if the new language can express one durable reaction.** I would put the existing `machine` notation on top of a new, checked way to handle an input and commit a decision. The same operation can support sequential `task` code. Neither spelling has to translate through the other. The current Gamma compiler would remain a useful comparison during the transition.

The distinction I missed in the first discussion was between a **state machine** as a way of describing behavior and **today's Gamma** as one specific language for writing those machines. A state can contain a table of a thousand jobs. Today's checker cannot express and consume that table safely. Compiling to transitions does nothing by itself to fix this.

This is a design recommendation. The [two working translations](../04-bench/payout-translation.md) use temporary programs and the existing SQLite store. They are evidence for the shape of the design. Neither adds `task` to the compiler.

The [next experiment](decision-core.md) uses a single decision table format for a payment and two concurrent Writer batches. It traces source into TLA+ and distinguishes the full proposal from the bounded subset.

## A decision a reviewer can see

Suppose budget has passed on order 7. Compliance job C9 is still running. Two approvals arrived early. The check deadline is 10:30. What can the application say?

```gamma
let passed = (await checks.all(within: 30s))?
let approval = (await Approvals.firstValid(order, within: 24h))?
let payment = Payments.open(order, passed, approval)?
```

These are the proposed [application lines](gamma-from-scratch.md#write-the-payout). The following is what I would want a reviewer to find by expanding the first line, in plain language.

```text
When budget passes for order 7
    record what budget checked and keep its evidence
    if compliance C9 is pending
        continue waiting for C9
        keep 10:30 and the two approvals in order
    otherwise require the matching compliance success
        finish the check group
        set the approval deadline once
        process the queued approvals in order
```

The old [budget handler](../04-bench/exp2-payout/payout.gamma#L140) already expresses most of the control flow. It closes one handle and uses `stay` when the other is live. It infers that the other check passed from an empty slot. If a programmer never created that handle, the slot is empty too. [That mistake compiled](../04-bench/safety-attribution.md#which-nearby-mistakes-did-get-caught). Both spellings in the new design must produce actual evidence for the same order before opening a payment.

## Which way can the translation go?

**Old syntax over new code.** A `state` becomes a case in a loop. Each `on` selects an input, computes a decision and returns to the loop. The saved value holds the current case and its data. There is no need to discover a clever sequence of `await` calls. The durable driver owns the loop.

```text
loop
    receive one recorded input for this instance
    compute a decision from the saved record and the input
    commit the decision together with the input
    stop on a final outcome
```

Receiving here only selects an input. Consuming it separately would lose it on a crash. A decision must describe which jobs and timers survive, which commands to enqueue and whether to defer or reconsider inputs. The driver must complete any required replay inside the same transaction. In the [race we ran](../04-bench/payout-translation.md#where-a-shared-runtime-hides-mistakes), inserting a chance to cancel between the last check and queued approval processing changed the outcome from paying to cancelled. A generic asynchronous loop with independent mailbox and database calls would leave that race open.

For the compatible subset, here is the expansion I would require. The old words still have precise meanings inside the new language.

| Old source | Decision the driver must carry out |
|---|---|
| `defer Approve` | Retain the original payload and its place in the queue. Deduplicate the incoming delivery once. |
| `ignore Approve` | Consume the delivery without saving it for later. |
| `stay Checking(s)` | Save the updated fields. Leave the original deadline, remaining attempts and deferred queue alone unless the handler explicitly acted on them. |
| `enter WaitingApproval(w)` | Retire the prior state's local timers and requests. Install the new state and timer and reconsider deferred inputs in order before the transaction ends. |

Those are consequences of choosing the old notation. A general task needs finer control. Completing one child must leave unrelated children and their timers alive. The common operations need to address individual waits, even if an old handler usually changes all of them at once.

**New code over old syntax.** The compiler can generate a named state for an outstanding bank call, another for lookup and a third for a retry timer. Save the values needed on resumption. A loop can revisit the same name with different values. The [second refusal](../04-bench/payout-translation.md#the-retry-that-broke-translation) showed how easy it is to miss one. For a fixed budget and compliance pair we could also generate the checking and draining handlers. The complexity moves into the library and compiler.

The old target has a concrete limit. Suppose two simultaneous requests to the same service can both return just `Pass`. The old handler cannot distinguish which one passed. A compiler can manufacture two operation names for a fixed pair or arrange for an adapter to supply the identity. Both change the interface. For an arbitrary number of outstanding requests, a checked association with the original job must survive storage, timeout and recovery. Serializing the calls would change which replies and cancellations can race. It would also change the deadline behavior.

## What I would build

```text
ordinary functions       existing machine syntax      structured tasks
        |                    |                               |
   checked data        explicit handlers             inferred waits
        |                    |                               |
        +--------------------+-------------------------------+
                             |
               typed decisions and durable records
                       /                  \
           execution and recovery       TLA+ projection
```

1. **Start with the existing parser and explicit machines.** Give `enter`, `stay`, `defer` and `ignore` precise expansions. Today `enter` can cancel all previous local requests, replace timers and cause FIFO replay even when the tag stays the same. Preserve this distinction for compatible programs. A locally cancelled outbox row cannot discharge a remote obligation.
2. **Check the resulting decisions.** Opening work records its identity, owner, original input and command together. A reply must match the live attempt and generation and carry appropriate evidence. A decision must account for each outstanding job. A timer belongs to its wait. Ending one wait must not erase unrelated work. A request to open a payment needs a durable uniqueness decision across instances. The current per-instance payout schema lacks that guarantee.
3. **Implement one structured operation at a time.** Begin with a single wait and loop. Compute which locals are needed after suspension, require a durable representation and give each published wait a stable identity. Then implement a two-job join with cancellation and drain using the same operations. Keep the expansion visible. A task used this way has no hidden host calls. General `parallel` cannot be an abbreviation for sending twice and awaiting twice.
4. **Keep a separate behavioral check.** Interpret the source on short schedules independently of the compiler. Compare each committed decision and the actual stored and delivered commands. For reusable proofs, show that resuming the saved record corresponds to continuing the source with every needed value. Account for which external events can intervene. Compare both directions when claiming equivalence. A safety argument allowing fewer behaviors alone could accept a program that never pays. Check progress under explicit assumptions.

I would keep the old spelling where it helps with event-heavy code and allow the new one where a sequence is clearer. This is one language with common data, modules, operations and ownership rules. The first implementation can use only the existing parser. The direct notation earns its place if it passes the translation checks and measurably improves review.

## Where compatibility ends

- **Same policy.** Preserve observable outcomes, legal orderings, public state projections, outstanding work and restart behavior. The old client exposes state tags. Renaming a private compiler label cannot silently rename those tags. Either supply the old projection or version the client.
- **Stronger policy.** The old payout can accept approval at the exact deadline when the timer has not been pumped. The proposed policy expires it. A faithful translation and a stricter policy must disagree here. Version that change and specify what happens to existing waits. Do not invent a new deadline from upgrade time.
- **Missing information.** If a persisted job lacks identity or evidence needed for the new rule, keep it under a supported old version, arrange an explicit safe handoff or block that migration. A new type annotation cannot restore a missing fact.
- **Formal checks.** A clean state graph is useful even when the exported data is insufficient. [TLC distinguished a lost request once given an invariant](../04-bench/payout-translation.md#two-kinds-of-green-tlc-result). The same exporter erased the difference between one and 24 hours. Require [coverage of each claim](gamma-verification.md#where-i-would-use-tla) before crediting the check.

## What existing work supports

The [Rust reference](https://doc.rust-lang.org/reference/expressions/block-expr.html#async-blocks) explains how suspension points and captured values can be represented while leaving their layout unspecified. Gamma would have to publish a durable schema for work that crosses releases. Erlang's [gen_statem](https://www.erlang.org/doc/system/statem.html) allows one callback or a callback per state, with the engine managing postponed messages and timeouts. Its state-change rules differ from Gamma's explicit same-tag re-entry.

[Reliable State Machines, Property 3.2 and Theorem 3.3](https://drops.dagstuhl.de/storage/00lipics/lipics-vol134-ecoop2019/LIPIcs.ECOOP.2019.18/LIPIcs.ECOOP.2019.18.pdf) require the durable result to be independent of lost volatile data. [Durable Functions, Theorem 6.4](https://angelhof.github.io/files/papers/durable-functions-2021-oopsla.pdf) compares storage and replay by matching behaviors in both directions. The [limits of those results](../02-studies/what-the-evidence-covers.md#what-survives-a-crash) matter when a real bank can act twice.

**My decision criterion** is whether the same checked operations handle two simultaneous jobs of one kind, out-of-order completion, a restart, a cancellation and an upgrade without trusting an arbitrary response label. I would use overlapping Writer batches for that test. A second pleasant spelling of payout alone would not justify a rebuild.
