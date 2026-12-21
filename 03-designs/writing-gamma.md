# What I would write in Gamma

**Language proposal · 21 December 2026.** The Gamma below is a design sketch. None of this proposed source was compiled. The [existing language](../QUICKSTART.md), [computation experiments](../04-bench/exp17-computation/README.md) and [Payout program](../04-bench/exp2-payout/payout.gamma) are separate evidence.

[Binary search](#1-binary-search) · [Warehouse](#2-warehouse) · [Payout](#3-payout) · [CI](#what-ci-owes-the-reader) · [What changed](#what-changed)

I would keep Gamma standalone. I want to see ordinary code where the program calculates something, and a named state where the program can go to sleep, crash, or take a different input. A reviewer should be able to delete the proof annotations on paper and still follow exactly what the application does on valid inputs.

Here are the rules I would teach first.

| What you write | What executes | What CI has to establish |
| --- | --- | --- |
| `fn` | A local calculation on immutable values. A loop may change local variables. | Every permitted input gives a result, without a bad index, arithmetic error or endless local loop, within the proved fragment. |
| `machine` | Each handler calculates one change. State, consumed input, timers and outgoing work commit together. | Each decision is safe and accounts for the work it owns. |
| `requires` | Internal callers supply the condition. Public entry validates the incoming snapshot or requires a validated value. | Every internal call satisfies the condition. Reject a public interface with an unchecked precondition. |
| `ensures` | No branch. A statement about the result of a call or one accepted event. | Every return or committed outcome in scope satisfies the statement. |
| `invariant` | No branch. A fact at the head of a loop or after each machine commit, including initialization. | Establish it once and preserve it for an arbitrary next iteration or input. |
| `decreases` | No branch. A measure of remaining local work. | The measure is well founded and strictly smaller on each return to the loop head. |
| `eventually` and `witness` | No branch. Claims about traces. | Explain progress under named assumptions, or show one execution respectively. |

The proposed `contract` attaches to the executable by name. It can live alongside it or in a separately reviewed policy file. It cannot change the next state. The examples live in separate modules. A predicate names a mathematical fact. A `fn` computes an actual value. A call to a function in a claim uses its proved meaning, including any precondition. Program arithmetic is checked. Arithmetic written directly in claims uses mathematical integers. A proof still owes every intermediate range check in the implementation.

## 1. Binary search

I want the insertion position **before** equal keys. On `[4, 4, 9]`, searching for 4 gives 0, for 6 gives 2, and for 10 gives 3. Empty input gives 0.

```gamma
fn lowerBound(xs: List<Nat>, key: Nat) -> Nat
  requires sorted(xs)
  ensures partition(xs, key, result, result)
{
  var lo = 0
  var hi = xs.length

  while lo < hi
    invariant partition(xs, key, lo, hi)
    decreases hi - lo
  {
    let mid = lo + (hi - lo) / 2
    if xs[mid] < key {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

predicate partition(xs: List<Nat>, key: Nat, lo: Nat, hi: Nat) {
  lo <= hi && hi <= xs.length &&
  (forall i in 0 ..< lo         => xs[i] <  key) &&
  (forall i in hi ..< xs.length => xs[i] >= key)
}
```

Read `partition` as “everything before lo is too small, everything from hi onwards is big enough”. At the end lo equals hi. Using the same index twice leaves no unclassified elements. This is the whole result contract. The standard predicate `sorted` means nondecreasing, duplicates allowed. `..<` excludes the upper endpoint.

`List` here has immutable indexed storage and a representable length. In this proposal `var` never escapes the call. There is no database record for `mid`, and no machine transition between comparisons.

**What CI supplies.** Initially both excluded regions are empty. When the interval is nonempty, `lo <= mid < hi`, so the access is legal and `mid + 1` fits. Sortedness lets each branch discard the entire appropriate half. Both branches shorten the interval. At exit the invariant establishes the result. A compiler can usually infer the width of this simple interval. I'd show the measure until the tool can explain its inference.

**What happens at a call.** A call on the output of a sort can use that function's ordering guarantee. A caller passing raw data over a public interface must pay for a sortedness check, normally linear, or obtain an opaque validated list once and reuse it. Sorting on entry would change the meaning of an index. Silently trusting the caller would make the proof conditional on an unverified promise.

Changing `<` to `<=` moves past equal elements. Changing `mid + 1` to `mid` can leave a one-element interval unchanged. The first breaks the partition. The second can preserve the partition forever.

**Evidence.** The [recursive Gamma search](../04-bench/exp17-computation/pure.gamma) ran. The [iterative Dafny search](../04-bench/exp17-computation/loop.dfy) and the translated recursive function were proved to agree after sorting. An indexed Gamma loop, internal reuse of validation and stack-safe lowering are proposed. In the tested linked representation, counting 512 elements submitted 131,328 nonempty cells for copying.

## 2. Warehouse

One machine owns one batch. Two desks can each have one live reservation. A refused order is remembered so a duplicate cannot silently succeed after stock changes. The public view includes both tickets and the latest answer, as in the [existing warehouse](../04-bench/exp16-transfer/stock/app.gamma).

This is the existing business logic. I added a contract to the desk selector and omitted versioning. A final expression can return a value in a pure function. The same selector can now be used in the owner rules. Its independent specification pins the meaning of desk one and desk two.

```gamma
type Desk = Nat where self == 1 || self == 2
type Order = Nat where self > 0
type Units = Nat where self > 0

type Ticket { order: Nat, units: Nat, status: String }
type Inventory {
  available: Nat,
  fulfilled: Nat,
  first: Ticket,
  second: Ticket,
  result: String
}

fn current(book: Inventory, desk: Desk) -> Ticket
  ensures desk == 1 => result == book.first
  ensures desk == 2 => result == book.second
{
  if desk == 1 { book.first } else { book.second }
}

fn record(book: Inventory, desk: Desk, ticket: Ticket) -> Inventory {
  if desk == 1 { book with { first: ticket, result: ticket.status } }
  else { book with { second: ticket, result: ticket.status } }
}

event {
  Reserve { desk: Desk, order: Order, units: Units }
  Cancel { desk: Desk, order: Order }
  Fulfil { desk: Desk, order: Order }
}

states { Open(Inventory) }

machine Warehouse(initial: Nat) {
  init() => {
    let blank = Ticket { order: 0, units: 0, status: "Empty" }
    enter Open(Inventory {
      available: initial, fulfilled: 0, first: blank, second: blank, result: "Ready"
    })
  }

  state Open(book) {
    on Reserve(e) => {
      let old = current(book, e.desk)
      if e.order < old.order {
        stay Open(book with { result: "Stale" })
      } else if e.order == old.order {
        if e.units == old.units {
          stay Open(book with { result: "Duplicate" })
        } else {
          stay Open(book with { result: "Conflict" })
        }
      } else if old.status == "Held" {
        stay Open(book with { result: "Busy" })
      } else if e.units > book.available {
        let denied = Ticket { order: e.order, units: e.units, status: "Short" }
        stay Open(record(book, e.desk, denied))
      } else {
        let held = Ticket { order: e.order, units: e.units, status: "Held" }
        let next = book with { available: book.available - e.units }
        stay Open(record(next, e.desk, held))
      }
    }

    on Cancel(e) => {
      let old = current(book, e.desk)
      if e.order != old.order {
        stay Open(book with { result: "Unknown" })
      } else if old.status == "Held" {
        let next = book with { available: book.available + old.units }
        stay Open(record(next, e.desk, old with { status: "Cancelled" }))
      } else if old.status == "Cancelled" {
        stay Open(book with { result: "Duplicate" })
      } else {
        stay Open(book with { result: "Closed" })
      }
    }

    on Fulfil(e) => {
      let old = current(book, e.desk)
      if e.order != old.order {
        stay Open(book with { result: "Unknown" })
      } else if old.status == "Held" {
        let next = book with { fulfilled: book.fulfilled + old.units }
        stay Open(record(next, e.desk, old with { status: "Fulfilled" }))
      } else if old.status == "Fulfilled" {
        stay Open(book with { result: "Duplicate" })
      } else {
        stay Open(book with { result: "Closed" })
      }
    }
  }
}

view Warehouse -> Inventory { Open(book) => book }
```

### What the warehouse owner writes

```gamma
fn held(t: Ticket) -> Nat {
  return if t.status == "Held" { t.units } else { 0 }
}

contract Warehouse {
  invariant stock:
    view.available + view.fulfilled
      + held(view.first) + held(view.second) == initial

  on Reserve(e) {
    let old = current(before, e.desk)
    let next = current(after, e.desk)

    ensures e.order > old.order && old.status != "Held" &&
            e.units <= before.available
         => next == Ticket { order: e.order, units: e.units, status: "Held" }

    ensures e.order > old.order && old.status != "Held" &&
            e.units > before.available
         => next == Ticket { order: e.order, units: e.units, status: "Short" }

    ensures e.order > old.order && old.status == "Held"
         => after.result == "Busy" && next == old
  }

  on Cancel(e) {
    ensures e.order != current(before, e.desk).order
         => after.first == before.first && after.second == before.second &&
            after.result == "Unknown"
  }
}
```

`view` means the current committed public projection. `before` and `after` are that projection on either side of the named event. Inside a claim `=>` means implication. All matching claims apply together. The owner can put the equation alone in the first version. The answer and identity claims add guarantees that no equation about units can imply.

**What CI supplies.** Establish total equals initial on creation. Suppose it holds for any admitted snapshot. Examine each event, including every unchanged outcome. For a successful cancellation the held ticket's quantity moves from the sum of holds to available, so the final total stays the same. Since the quantities are nonnegative and initial fits, this also gives a bound for the checked addition. The compiler still needs a separate proof for any temporary expression, such as adding one before subtracting it. Each event leaves a state satisfying the same equation. By induction all finite prefixes do. The warehouse may remain open indefinitely.

**What the equation misses.** The wrong refund and replacing the running shipment total both failed conservation in the [retrospective trial](../04-bench/exp17-computation/README.md#back-to-the-two-desks). The exact-fit refusal, forgotten refusal and stale cancellation needed ticket conditions. The original proof still accepted Busy becoming Short. The new Busy claim above is deliberately stronger. A similar extension requires a decision by the owner about which answers matter. These few claims leave other behaviours unspecified, including the precise reply to every duplicate.

The [reusable induction](../04-bench/exp17-computation/step.dfy.in) ran on two one-state machines. The direct public-view contract above is a design choice. The experiment took five lines of external Dafny to define warehouse quantity and another 24 for three ticket rules. The equation in Gamma is the proposed way to remove the ceremony of invoking that proof.

## 3. Payout

This is where I would insist on seeing the states. If the bank times out, an earlier request might already have moved money. Repeating a function call and issuing another bank request mean very different things.

The design below follows the [current payout](../04-bench/exp2-payout/payout.gamma) through parallel checks, draining, approval, payment, lookup and retry. It sketches one new release. Logging, the old release's migration and the implementations of the imported protocols are outside this example. Migration would still have to preserve live work, including IDs, deadlines, evidence and attempt counts.

### Values and boundaries

```gamma
use Checks, Approval, Bank, Review

type Amount = Nat where self > 0
type Order {
  caller: String, request: String,
  beneficiary: String, currency: String, amount: Amount
}

type Payment {
  order: Order, checks: Checks.Passed, approval: Approval.Token,
  key: Bank.Key, cutoff: Instant
}

type Attempt { payment: Payment, number: Nat }
type Stop = Decline(String) | Abort

event {
  Approve(Approval.Submission)
  Cancel
}

states {
  Checking(Checks.Group)
  Draining { pending: Checks.Drain, target: Stop }
  WaitingApproval(Checks.Passed)
  Paying(Attempt)
  Reconciling(Attempt)
  RetryWait(Attempt)
  terminal Paid(Bank.Receipt)
  terminal Rejected(String)
  terminal Cancelled
  terminal NeedsReconciliation(Review.Case)
}
```

I would require the following imported contracts to be separately reviewable and checked. These are proposed library interfaces. None of these names gives the compiler permission to assume a business fact.

| Interface | Promise the caller relies on |
| --- | --- |
| Admission by `(order.caller, order.request)` | Persist the immutable order. Identical resubmission attaches to the same instance. A different order with that identity is rejected. |
| `Checks.run` | Commit two distinct calls on this order. The returned group owns the outstanding jobs. A pass on one saves its evidence. Only two correlated passes can produce `Checks.Passed`. |
| `Checks.drain` | Consume the outstanding group. Issue cancellation for each outstanding job and retry after timeout or uncertain completion. Complete only on matching final evidence for every job. An empty group completes immediately. |
| `Approval.verify` | A pure check against the exact order, approver and authorization epoch. Success returns a sealed token. The imported validator's correctness is an explicit dependency. |
| `Bank.key` | One stable provider key per caller-scoped request in the provider namespace. No independent producer may reuse it for a different operation. |
| `Bank.pay` and `Bank.lookup` | Each call has its own durable identity. Only its correlated outcome can resolve that wait. A timeout ends a wait. The provider might still act. Lookup reads by the persisted key. |
| `Review.open` | Atomically save a durable local case for this payment and return its identifier. Failure to save rolls back the transition. Review has no automatic permission to pay again. |

These are substantive design choices. For instance, the [current demonstration token](../04-bench/exp2-payout/approval.gamma) contains a request, approver and epoch. The proposed token binds the entire order. The current example's terminal reconciliation key alone does not establish durable acceptance by a human review system.

### The machine

```gamma
machine Payout(order: Order) keyed by (order.caller, order.request)
  uses Checks, Bank, Review
{
  init() => {
    let jobs = start Checks.run(order, timeout: 10s)
    enter Checking(jobs)
  }

  state Checking(jobs) after 30s => CheckExpired {
    defer Approve

    on jobs.Passed(proof) => enter WaitingApproval(proof)

    on jobs.Failed(why, remaining) => {
      let pending = start Checks.drain(remaining, timeout: 5s)
      enter Draining { pending: pending, target: Decline(why) }
    }

    on CheckExpired => {
      let pending = start Checks.drain(jobs, timeout: 5s)
      enter Draining { pending: pending, target: Decline("checks expired") }
    }

    on Cancel => {
      let pending = start Checks.drain(jobs, timeout: 5s)
      enter Draining { pending: pending, target: Abort }
    }
  }

  state Draining(d) {
    ignore Cancel, Approve
    on d.pending.Done =>
      match d.target {
        Abort => enter Cancelled
        Decline(why) => enter Rejected(why)
      }
  }

  state WaitingApproval(checks) after 24h => ApprovalExpired {
    on Cancel => enter Cancelled
    on ApprovalExpired => enter Rejected("approval expired")

    on Approve(a) =>
      match Approval.verify(order, a) {
        Err(_) => stay WaitingApproval(checks)
        Ok(token) => {
          let p = Payment {
            order: order, checks: checks, approval: token,
            key: Bank.key(order), cutoff: now + 6d
          }
          send Bank.pay(p, timeout: 10s)
          enter Paying(Attempt { payment: p, number: 1 })
        }
      }
  }

  state Paying(a) {
    ignore Cancel, Approve

    on Bank.pay::Paid(receipt) => enter Paid(receipt)

    on Bank.pay::Fatal(why) =>
      if a.number == 1 {
        enter Rejected(why)
      } else {
        enter NeedsReconciliation(Review.open(a.payment))
      }

    on Bank.pay::Expired =>
      enter NeedsReconciliation(Review.open(a.payment))

    on Bank.pay::{TimedOut | UncertainCrash} => {
      send Bank.lookup(a.payment.key, timeout: 5s)
      enter Reconciling(a)
    }
  }

  state Reconciling(a) {
    ignore Cancel, Approve

    on Bank.lookup::Found(receipt) => enter Paid(receipt)

    on Bank.lookup::{NotFound | TimedOut} =>
      if a.number >= 5 || now >= a.payment.cutoff {
        enter NeedsReconciliation(Review.open(a.payment))
      } else {
        enter RetryWait(a)
      }
  }

  state RetryWait(a) after 5s => RetryNow {
    ignore Cancel, Approve

    on RetryNow =>
      if now >= a.payment.cutoff {
        enter NeedsReconciliation(Review.open(a.payment))
      } else {
        send Bank.pay(a.payment, timeout: 10s)
        enter Paying(a with { number: a.number + 1 })
      }
  }
}

view Payout -> Outcome {
  Checking | Draining | WaitingApproval | Paying | Reconciling | RetryWait => Pending
  Paid(r) => Paid(r)
  Rejected(why) => Rejected(why)
  Cancelled => Cancelled
  NeedsReconciliation(c) => NeedsReconciliation(c)
}
```

`Outcome` is the public sum of the five alternatives on the right. The machine's private states could change independently. `start` starts a durable subprotocol. `send` commits one outgoing request. `Review.open` is a local transactional operation that is legal only in a decision. None of those operations is legal in a pure function.

The proposed group is a way to reuse a machine. Both Group and Drain are linear. The evidence of success can be retained across retries. Its expansion must be available for inspection. For each of budget and compliance it keeps a live handle or a recorded pass. A failing reply closes its own job. A timeout or uncertain outcome produces Failed with that job still outstanding. A fail-fast transition transfers all unclosed handles into draining. A cancellation reply for the wrong job closes nothing. The group consumes each live handle exactly once. If these transitions cannot be exposed to the verifier, keep the [explicit handlers](../04-bench/exp2-payout/payout.gamma).

`stay` preserves an existing deadline. `enter` starts the new state's timer. The proposed scheduler processes deferred approvals in admission order at the join before accepting a newer event. It checks expiry before consuming an approval, including at equality. The first valid approval opens the payment and records its first command in the same decision. A cancellation processed earlier wins. Once payment opens, cancellation cannot promise that money did not move. Give competing external inputs a per-instance admission order. The join drains earlier deferred approvals within the same atomic decision. An already committed cancellation takes precedence. Bound the deferred queue at admission and expose a full queue to the caller. Adding a scheduling opportunity at the join changes the answer.

A late timer can fire well beyond the five-second wait. That is why there is a second cutoff check. `now` denotes the sampled decision time. CI must also establish the representable range of `now + 6d` and other deadlines or require explicit handling of time overflow. An unconstrained clock leaves that check open.

### What the Payout owner writes

```gamma
contract Payout {
  let uncertainPayment = received(Bank.pay::TimedOut) ||
                         received(Bank.pay::UncertainCrash)

  on send Bank.pay(p) {
    ensures p.order == order
    ensures p.checks.order == order && p.approval.order == order
    ensures p.key == Bank.key(order)
    ensures now < p.cutoff
    ensures p == firstSent(Bank.pay).argument
    ensures p.cutoff == firstSent(Bank.pay).time + 6d
    ensures sent(Bank.pay) > 1 =>
      since previousSent(Bank.pay) {
        received(Bank.lookup::NotFound) || received(Bank.lookup::TimedOut)
      }
  }

  on send Bank.lookup(key) {
    ensures key == Bank.key(order)
  }

  invariant requests: sent(Bank.pay) <= 5

  invariant paid_with_evidence:
    forall r where view == Paid(r) =>
      received(Bank.pay::Paid(r)) || received(Bank.lookup::Found(r))

  on receive Bank.pay::Paid(r) {
    ensures after == Paid(r)
  }
  on receive Bank.lookup::Found(r) {
    ensures after == Paid(r)
  }

  invariant unresolved:
    uncertainPayment && terminal =>
      view is Paid || view is NeedsReconciliation

  invariant case_saved:
    forall c where view == NeedsReconciliation(c) =>
      Review.recorded(c, order)

  eventually terminal under WorkerProgress, CheckDrainProgress

  witness view is Paid
  witness sent(Bank.pay) == 5
  witness uncertainPayment && view is NeedsReconciliation
}
```

This is proposed owner notation. The history bindings are evaluated at each relevant step, per instance. Receipt and lookup facts include their correlated request and key. The notation elides those fields when the correlation is unique. `on send` quantifies over each committed outbox command, including commands on the first transition. `firstSent` includes the current commitment, so retries must preserve the first command's **whole payment**, including the original cutoff. A separate equality pins the first cutoff. The retry rule restricts the history to the interval after the immediately preceding payment request and before the new one. A lookup from two attempts ago cannot justify another attempt. `sent` counts distinct committed requests per instance, regardless of delivery retries. `received` ranges over accepted, correlated results of this instance. `uncertainPayment` abbreviates “there has been a payment timeout or uncertain crash”. `terminal` means the instance reached a terminal state. `forall r where` binds the payload of a matching public variant.

For a useful review I would also require the rules at the service boundary. The examples below distinguish a runtime gate from proof-only annotations. A failed gate blocks the action and reports the failure. A failed gate on an already committed payment cannot silently abandon the pending obligation.

```gamma
boundary Payout {
  enforce on issue Bank.pay(p) {
    require p == committed.argument
    require p.order == admitted.order
    require p.cutoff == firstSent(Bank.pay).time + 6d
    require issuedAt < p.cutoff
  }

  audit Bank.ledger by (order.caller, order.request) {
    invariant postings.count <= 1
    invariant forall entry in postings =>
      entry.order == order && entry.key == Bank.key(order)
    invariant forall r where view == Paid(r) =>
      exists entry in postings where entry.receipt == r
  }
}
```

`committed` refers to the durable command being issued and `admitted` to a separately retained original order. The first send time uses the same decision clock as the calculation of the cutoff. Expiry before issuance records Expired for the corresponding attempt. Corrupt data must quarantine the work for recovery and prevent issuance. A rejection is observable. CI should test the error paths as well as the green one.

`audit` evaluates independent provider evidence at a consistent observation point. It needs complete records for that request through that point. An unavailable or lagging feed leaves the result open. It establishes facts about the observed history. It cannot rule out a future late copy.

**Five committed requests is a different claim from one actual debit.** To argue for uniqueness, the bank must atomically bind key to intent, reject expired copies at acceptance, and deduplicate for at least the agreed retention window. The proposed six-day cutoff assumes a bank retaining keys for at least seven days, compatible clocks or a safety margin and no outside reuse. Paid and Found must refer to this operation. Fatal on the first attempt must rule out a posting by any copy of that attempt. Fatal on a retry says nothing about an earlier uncertain request. Without those commitments, keep the ledger claim conditional and reconciliation explicit.

`WorkerProgress` requires eventual recovery, advancing time, service of pending work, replies or timeout, and ability to commit a required handoff. `CheckDrainProgress` requires eventual final cancellation evidence under repeated requests. Neither requires a human to approve. Progress permits expiry or review. The three witnesses ask for actual paths, including one that reaches the fifth request. A witness of success cannot establish that every eligible approval will be paid.

The [owner policy](../04-bench/exp2-payout/payout.policy) already asks about intervening lookups and honoring receipts. Here the retry rule covers every repeated request. The receipt rule compares the actual receipt. A full replacement would still need the remaining witnesses, a checked protocol implementation and live upgrade verification.

## What CI owes the reader

For both a loop and a machine, the checker asks whether entry establishes the invariant and whether a legal step from a state satisfying it preserves it. For a loop the checker also proves that stopping implies the promised result and that continuing decreases the measure. For a machine, it checks the public response to each event, even an event that leaves the state unchanged. A machine only owes progress when the owner asks for it.

I would give each claim a result with its scope. Below is an illustrative report layout, **not output from the proposed language**.

| Claim | Appropriate evidence | What would leave it open |
| --- | --- | --- |
| `lowerBound` returns the first legal index | Deductive proof on every sorted input of representable length, plus evidence that public entry checks or preserves sortedness | An unchecked caller, a missing termination argument or a collection operation with unknown semantics |
| Stock equals the original batch | Initial and preservation proofs over exact event semantics, followed by induction | An unmodelled handler, a migration that can violate the equation or a store that can admit arbitrary state |
| A busy desk answers Busy | A before/after property of the public answer plus a separately written SQLite expectation | A projection that hides or rewrites the answer |
| Payout issues at most five committed commands | A bound on the number of matching outbox insertions in the decision graph and a replay reaching five | Counting only a mutable application field |
| Payout reaches a terminal outcome | Temporal check with explicit schedules, bounds, failure choices and progress assumptions | A fair retry cycle, a missing branch of the drain protocol, or an unjustified assumption |
| One bank posting | Independent ledger observations for a named period. A universal claim also needs a provider model and a demonstrated connection to the provider. | Only local command data, a partial audit, or delayed copies that can outlive deduplication |

### Where TLA+ fits

One typed representation should describe pure expressions, checked failure and the decisions that use them. A loop iteration is a proof step. A durable commit is a visible machine step. The former does not add a scheduling point to the latter.

For example, consider the retry timer delivered before the cutoff. A schematic fragment of the temporal model might read as follows. This omits scheduler bookkeeping, other variables and the alternate expiry branch.

```tla
Retry ==
  /\ phase = "RetryWait"
  /\ retryDue
  /\ now < payment.cutoff
  /\ phase' = "Paying"
  /\ attempts' = attempts + 1
  /\ outbox' = Append(outbox, Pay(payment))
```

There is deliberately **no** guard `attempts < 5` on this action. The code tests the ceiling in Reconciling. Injecting the owner's desired bound as an extra guard would hide a bug if someone deleted the earlier check. The independent observer counts committed Pay commands, even after the outbox rows are removed. A version that resets attempts must be free to reach a sixth request in the model and in replay.

Some local calculations can be represented by their verified contracts. A summary that permits more results than the code may invent a trace. Reproduce it against the executable before calling it a bug. A summary that drops possible behaviours can hide a bug. Keep the claim open without a justification of coverage. Progress additionally needs a justification that abstraction preserves the relevant infinite behaviours and fairness. A bounded TLC run has precisely the scope of its model.

I'd keep arithmetic and implication solving behind the compiler. Dafny is a useful experimental backend here. Lean can independently check mathematical lemmas or evidence about an exported graph. Neither a generated proof nor a second solver establishes by itself that the runtime executed the same decisions.

## What changed

| Earlier finding | What still holds | What this adds |
| --- | --- | --- |
| [Functions, tasks and explicit machines](decision-core.md) can describe the same durable decisions. | Keep explicit state where waits, cancellation and ownership matter. A task remains useful if its expansion preserves that behaviour. | Local iteration has a separate execution rule. No outbox, scheduler or recovery record for a binary search iteration. |
| [The verification core](verification-core/adoption.md) can prove bounds and find arithmetic failures without a business policy. | Keep those automatic checks. The five-request proof already exists for the current Payout. | A small owner equation can give a meaning to several arithmetic operations together. It can catch lost stock even when every calculation fits. |
| [The frozen comparison](../04-bench/exp16-transfer/README.md) replayed differences on 15 of 15 selected faulty edits. | Comparison remains useful when nobody has written a rule. A deliberate edit can obscure another change. | A property like conservation applies to the first release and can survive intentional changes without a reference executable. |
| [The computation study](computation.md) demonstrated an external deductive translation. | The original function bodies and one-state update model were enough for the particular proofs. The translation remains a trust boundary. | This document proposes where the claims live in Gamma, who checks calls, and how they compose with machines, time and provider evidence. |

The mathematical idea is ordinary induction. Its value here is how little of the argument the application author might have to write. The two-machine result supports generating conservation arguments for that family. It gives no general method for discovering desired outcomes. The warehouse rules were written after seeing the faults. The new direct source syntax, the stronger approval and payment interfaces, the typed connection between execution and proofs, and the proposed CI report remain designs.

**My decision would be to keep the machine model.** Replace the parts of local computation that make iteration expensive or prevent a caller from relying on a proved result. Keep the existing comparison, replay and temporal checks. If computing the next decision and proving it safe still require two independent definitions of the language, rebuild that shared layer before adding more surface features.
