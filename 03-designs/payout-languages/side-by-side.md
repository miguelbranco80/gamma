# Payout side by side

[Shared policy and assumptions](README.md) · [A · Handlers](handlers.md) · [B · Rules](rules.md) · [C · Types](types.md)

**Paper review.** Each column describes the same externally visible decisions. The code fragments below abbreviate the full proposals linked above. Error messages are examples of what the designs ought to explain. No checker produced them.

## Which version would you want to review?

Read one column down for a complete story. Read across to see where the same business decision appears in each language.

| Decision | A · Follow the function | B · Read the cases | C · Follow the evidence |
|---|---|---|---|
| Start | `startCheck(Budget)` and `startCheck(Compliance)` return live handles. | `pending = newJobs(...)` defines both jobs. `issue Run(job) for job in next.pending` starts them. | `Jobs for pending` means the owner holds those specific jobs. |
| Approval comes early | `return defer(input, checks)` | `Checking + Approve -> same` with `defer input fifo` | Keep the checking owner and enqueue the raw input. No `Grant` exists yet. |
| One check passes | `takeMatching` returns the completed job and the rest. `if rest.empty` chooses the next phase. | Two rows partition `rest is empty` and `rest is not empty`. | `More(rest)` retains exactly the remainder. `Both(ready)` requires evidence for both original jobs. |
| Failure or cancellation | `drain(rest, target)` iterates over remaining jobs. | `cases drain` expands into an empty and a nonempty row at each use. | `DrainResult for jobs and target` constrains the result and the set of cancel commands. |
| Last job closes | `if rest.empty` returns the saved outcome. | `Draining + Drained` ends only on the empty row. | Only `Empty(none)` supplies the right to `finish`. |
| Approve | `verify(intent, input)` then `open(ready, grant, ...)` | `Awaiting + Approve` selects `Invalid` or `Valid`. Only the latter issues `Pay`. | `begin` needs both `Ready` and `Grant for ready.intent`. |
| Uncertain payment | Call `lookup(payment)`, which schedules one read. | `Paying + Unknown -> Looking` preserves the order and counter. | The unresolved owner moves to lookup for the same order. A new `Ready` cannot be constructed. |
| Receipt arrives | `if matches(order, receipt)` permits `settle`. | `Looking(order) + Found(receipt for order)` matches the same operation. | `settle` accepts only `Receipt for payment.order`. A decoder establishes the relationship. |
| Lookup misses | `inconclusive` tests the earliest time first, then the counter. | Three disjoint rows select expiry, exhaustion or waiting. | `nextWake` returns `TooLate`, `NoAttempts` or `Available` with the corresponding owner. |
| Retry comes due | Test the clock, then invoke `retry` with checked preconditions. | Read the late and timely rows beside each other. | `window` returns an expired owner or a permit valid for this decision. |
| Give up automatically | `handOff` promises a case and an outcome in one commit. | Every `Review` destination expands to the same case transfer. | The return type requires a case for this unresolved order. |

The shared store enforces admission, atomicity and exclusion between commits. All three rely on independent authentication and a provider that enforces expiry. A shorter column earns no credit for omitting one of those duties.

## Four review questions

Before opening the answers, choose which column gives you enough information to decide. A language earns credit for making a missing fact obvious too.

### 1. Does attempt five send a sixth payment?

A read times out on attempt five. The earliest retry would also miss the deadline.

| [A · Ordered branches](handlers.md#resolve-look-up-or-keep-responsibility) | [B · Alternatives](rules.md#account-for-uncertainty-and-expiry) | [C · Result of a decision](types.md#approve-pay-and-reconcile) |
|---|---|---|
| `if wake >= cutoff`<br>`  return handOff(Expired)`<br>`if attempts >= 5`<br>`  return handOff(Exhausted)`<br>`return wait(wake)` | `late -> Review(Expired)`<br>`early and full -> Review(Exhausted)`<br>`early and room -> Waiting` | `match nextWake(payment, now)`<br>`  TooLate -> handOff(Expired)`<br>`  NoAttempts -> handOff(Exhausted)`<br>`  Available(wait) -> Waiting(wait)` |

Here `late` means the earliest wake is at or after cutoff, `early` is its complement, and `full` means five reservations.

<details>
<summary>Expected answer and one faulty edit</summary>

No sixth reservation. All three select expiry. A gives expiry priority through branch order. B says explicitly that exhaustion applies only before expiry. C requires reading the definition of `NextWake`. In C the order of the match arms tells us nothing about priority.

Move the exhaustion branch above expiry in A. The reported reason changes while the safety bound still holds. In B simply reorder the rows and nothing changes. In C inspect the constructors' conditions. If the reason matters to operators, preserve it in the independent promise or the test oracle. The original five-call requirement alone cannot tell the difference.

</details>

### 2. Can the right number be attached to the wrong customer?

A and B each ordered 100. An old lookup response contains A's correct provider key. An adapter accidentally pairs it with B's genuine receipt number.

| [A · Helper interface](handlers.md#change-the-software-while-the-bank-is-replying) | [B · Join](rules.md#change-the-software-while-the-bank-is-replying) | [C · Binding](types.md#the-revealing-case-is-the-old-receipt) |
|---|---|---|
| `ensures Found => matches(pending, result.receipt)` | `OldFound(provider, key, number)` binds all fields in one authenticated row. | `receipt(reply, binding)` requires the register binding for this authenticated posting. |

<details>
<summary>Expected answer and where trust runs out</summary>

Quarantine the mismatch. Treat the lookup as inconclusive. The non-obvious question is **where the swap happened**.

- After authentication, A needs a real comparison against the authenticated input, B must keep all three fields bound to the same row, and C can require the exact posting to which the evidence refers. Copying A's key into a new receipt and comparing the copied key proves nothing.
- Inside a trusted decoder, all three can be fooled. Mutate the decoder and compare against the provider's independent ledger. An authenticated key with an unrelated unsigned receipt number is insufficient evidence.

A strong library that never separates the posting can prevent the mix-up too. C's added value is greatest if different teams need to take evidence apart and safely put it back together.

</details>

### 3. May an agent change five to fifty?

The agent changes the implementation, updates its local specification and reports that all checks pass.

| A · Possible coordinated edit | B · Possible coordinated edit | C · Possible coordinated edit |
|---|---|---|
| Increase the retry precondition, the waiting invariant and the miss threshold. | Widen the waiting domain, adjust the miss partition and change the retry guard. | Change `1..4` to `1..49` and revise `NextWake` and the attempt bounds. |

<details>
<summary>Expected answer and the independent check</summary>

A coordinated edit can be internally consistent in every design. Keep an independently authored acceptance rule outside all three. Use an input schedule where every payout times out, every read misses, every timer arrives promptly and the window is still open. The required history is five reservations, at most five mutating calls and a durable handoff. A sixth reservation violates the promise before a sixth call occurs. A separate adapter that retries internally may violate the call limit without reserving anything.

Compare this with a valid edit that extracts the same constant into a policy module. The independent limit must remain five in both cases. Importing the application's new limit into the observer would erase the test. If the business really changes the limit, review it as a policy change and decide which limit applies to already admitted work.

</details>

### 4. Can a proof pass while every eligible payout fails?

The agent changes the approval handling to reject every request.

| A · Local consequence | B · Local consequence | C · Local consequence |
|---|---|---|
| A sufficiently strong postcondition on valid approvals can reject the edit. A generic negative outcome alone cannot. | A complete, nonoverlapping table may always choose rejection. | A result type requiring a first payment on valid input helps only if the program actually classifies the input as valid. |

<details>
<summary>Expected answer and the missing observation</summary>

Yes, with a weak specification. None of the three can infer who deserved approval from the code under review. Construct the healthy scenario from independent submitted input, valid grant evidence, available services and prompt scheduling. Require a matching posting and public receipt for **each** eligible request. Starting the test only after the application has accepted the approval lets it evade the requirement.

Conversely, deliberately break the observer by removing its healthy case. The rejecting implementation should now survive that weaker check. This shows which evidence caught it.

</details>

## What changes over five releases?

These are design predictions for the [same briefs](../../04-bench/payout-evolution.md). No agent evolution runs have taken place.

| Release | A · Where to edit | B · Where to edit | C · Where to edit | Shared acceptance witness |
|---|---|---|---|---|
| R1 admission | Define constructors and helper contracts. | Declare initial rows and required fields. | Define owners, identities and validators. | One caller resubmits after eight days. Same intent joins, changed amount conflicts. |
| R2 split checks | Split handlers and preserve pass facts at both entries. | Partition checking rows and check coverage in each new state. | Show each new representation yields the same outstanding jobs and evidence. | One job complete, one live, invalid then valid approval queued. Old client still works. |
| R3 rename a timer | Transform stored timer and document unchanged due time. | Translate old trigger and retain its original instant. | Return a timer for the same request and instant under the new name. | An already overdue timer beats fresh approval. A future timer never gets a fresh 24 hours. |
| R4 old lookup | Validate the old representation against the immutable register. | Join the old row to the original claim and register. | Recover a matching binding or explicit uncertainty. | A's old receipt succeeds. B's receipt for the same amount cannot settle A. An old claim generation stays fenced. |
| R5 optional reference | Update validators and projections, preserve old defaults. | Extend the intent and receipt rows and old-input translations. | Extend the intent family and establish compatibility for old evidence. | Existing clients can omit the reference. New callers get exactly the reference they approved. |

An old signature that never covered a required fact cannot be strengthened by changing a type. Compare a permitted absent reference with a fabricated reference. The first can preserve an old promise. The second changes it.

## My design judgment

| Criterion | A · Handlers | B · Rules | C · Types |
|---|---|---|---|
| Expressiveness | Natural for custom computations and branches | Direct for finite decisions and combinations of events | Strongest for reusable relations between inputs, outputs and collections |
| Readability | Trace one path through calls | Compare alternatives without mentally executing a branch order | Read concise interfaces when definitions are close by. A failed proof is the hard test |
| Composability | Functions compose naturally. Their conditions can grow | Shared case groups remove repetition. Interactions between groups need expansion | Carry the relationship across module boundaries. Joining unrelated values needs evidence |
| Verification | Local preconditions and postconditions plus ownership | Exhaustive, disjoint rules and resource accounting | Dependent results can rule out mismatched values and owners |
| Evolvability | A new precondition ripples through callers | A new event ripples through tables | Changing an index can ripple through proofs and old decoders |
| Conceptual economy | Familiar control flow plus contracts and ownership | Few visible operations if timing, carry-over and expansion rules stay small | A uniform underlying idea with the largest burden on diagnostics and tooling |

**For payout I would start with B as the view a reviewer sees.** The three possible results of a lookup miss make a better decision table than a stack of conditions. A is my control for writing everyday logic. C earns attention at joins and migrations, especially when independently owned modules exchange receipts.

One design worth testing on paper is to write A and derive B's table for review, backed by C's evidence where identities cross modules. Require the table to show the actual branch priority, hidden actions and unresolved predicates. If it cannot do that faithfully for ordinary helpers, prefer authored rules for those decisions. Keep **one** editable implementation. The public contract remains independently editable because it answers a different question.

This recommendation is provisional. To challenge it, give different readers just one column and its linked source before showing the answers. Ask them to predict the exact outcome, find the line responsible, identify a missing environmental assumption and distinguish a safe edit from a faulty one. Record accuracy, time and extra definitions opened. A reader who notices that the evidence is insufficient has learned something important.
