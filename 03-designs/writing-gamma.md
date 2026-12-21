# What I would write in Gamma

**Language proposal · 21 December 2026.** The Gamma below is a design sketch. None of this proposed source was compiled. The [existing language](../QUICKSTART.md), [computation experiments](../04-bench/exp17-computation/README.md) and [Payout program](../04-bench/exp2-payout/payout.gamma) are separate evidence.

[Run the implemented examples](../04-bench/exp18-prototype/README.md). Search now has a checked local loop. The warehouse has named commit checks. Payout uses its existing owner policy and executable approval schedules. The richer forms below remain design proposals.

[Binary search](#1-binary-search) · [Warehouse](#2-warehouse) · [Payout](#3-payout) · [CI](#what-ci-owes-the-reader) · [What changed](#what-changed)

I would keep Gamma standalone. I want to see ordinary code where the program calculates something, and a named state where it can wait, recover or take a different input. Removing the proof annotations on paper should leave the program's behaviour on valid inputs easy to follow.

I tried to break the [first sketch](https://github.com/miguelbranco80/gamma/blob/83d161bb/03-designs/writing-gamma.md). [All three examples exposed a gap](../04-bench/exp17-computation/review.md). In this revision the programmer has to maintain the facts the **next call** needs. The owner can specify **what changed** as well as what stayed true. A promise to a customer starts with **what they submitted**, even if the program ignores it.

Here are the rules I would teach first.

| What you write | What executes | What CI has to establish |
| --- | --- | --- |
| `fn` | A local calculation on immutable values. A loop may change local variables. | Every permitted input gives a result, without a bad index, arithmetic error or endless local loop, within the proved fragment. |
| `machine` | Each handler calculates one change. State, consumed input, timers and outgoing work commit together. | Each decision is safe and accounts for the work it owns. |
| `requires` | Internal callers supply the condition. Public entry validates the incoming snapshot or requires a validated value. | Every internal call satisfies the condition. Reject a public interface with an unchecked precondition. |
| `ensures` | No branch. A statement about a call, action or event. | Check every matching outcome, including a refusal or an unchanged result when in scope. |
| `invariant` | No branch. At a loop head, on entry to a private state, or at every public commit including creation, according to scope. | Establish it on entry and preserve it at every next point in its scope. |
| `decreases` | No branch. A measure of remaining local work. | The measure is well founded and strictly smaller on each return to the loop head. |
| `eventually` and `witness` | No branch. Claims about traces. | Explain progress under named assumptions, or show one execution respectively. |

The proposed `contract` attaches to the executable by name. It can live alongside it or in a separately reviewed policy file. It cannot change the next state. The examples live in separate modules. A predicate names a mathematical fact. A `fn` computes an actual value. A call to a function in a claim uses its proved meaning, including any precondition. Program arithmetic is checked. Arithmetic written directly in claims uses mathematical integers. A proof still owes every intermediate range check in the implementation.

## 1. Binary search

**Implemented subset.** [The executable search](../04-bench/exp18-prototype/search.gamma) uses inline quantified ranges in a standalone pure function. [Execution and proof tests](../04-bench/exp18-prototype/README.md#binary-search) cover all admitted lengths by induction and include a bad subscript as a control. The reusable predicate and invocation from a machine below are design sketches.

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

**Evidence.** The [recursive Gamma search](../04-bench/exp17-computation/pure.gamma) ran. The [iterative Dafny search](../04-bench/exp17-computation/loop.dfy) and the translated recursive function were proved to agree after sorting. The [indexed Gamma loop](../04-bench/exp18-prototype/search.gamma) now runs iteratively. Internal reuse of validation remains a proposal. In the tested linked representation, counting 512 elements submitted 131,328 nonempty cells for copying.

### Who keeps the list sorted?

Suppose a service stores anonymous bin capacities and takes a request from the smallest bin that fits. Starting at `[1, 2]`, taking 2 can leave `[1, 0]`. The quantities are right. A second search for 1 can miss the unit. [That happened after reopening SQLite](../04-bench/exp17-computation/review.md#1-binary-search-inside-a-machine).

Here is the additional code I would write. `withIndex` returns an immutable list with one cell replaced.

```gamma
event { Take { units: Nat } }
states { Ready(List<Nat>) }

machine Bins(initial: List<Nat>) {
  init() => enter Ready(sort(initial))

  state Ready(xs) {
    invariant sorted(xs)

    on Take(e) => {
      let i = lowerBound(xs, e.units)
      if i == xs.length {
        stay Ready(xs)
      } else {
        let next = xs.withIndex(i, xs[i] - e.units)
        stay Ready(sort(next))
      }
    }
  }
}
```

The private invariant belongs to `Ready`. The checker can use it to justify `lowerBound` only if every way into `Ready` establishes it, including `stay`, migration and recovery. Here `sort` must promise nondecreasing output and preservation of the multiset of capacities. A faithful reload can inherit the original proof. An imported snapshot needs validation or separate evidence. Delete the second sort and CI should point at the state being saved. Sorting on every debit is a simple control with a cost. The owner need only ask which quantities moved. A different implementation could maintain an index instead.

## 2. Warehouse

**Implemented subset.** [The executable version](../04-bench/exp18-prototype/warehouse.gamma) uses `checks` on saved fields. [Tests](../04-bench/exp18-prototype/README.md#warehouse) exercise the initial values, movement, tickets and replies. The syntax and public-view scope below remain a proposal.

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

  on init {
    ensures after.available == initial && after.fulfilled == 0
    ensures after.first == Ticket { order: 0, units: 0, status: "Empty" }
    ensures after.second == after.first && after.result == "Ready"
  }

  on input(e) {
    let old = current(before, e.desk)
    let matchingHold = old.status == "Held" && e.order == old.order
    let shipped = e is Fulfil && matchingHold

    ensures after.fulfilled == before.fulfilled + (if shipped { old.units } else { 0 })
    ensures e.desk == 1 => after.second == before.second
    ensures e.desk == 2 => after.first == before.first

    ensures current(after, e.desk) == match e {
      Reserve(r) =>
        if r.order > old.order && old.status != "Held" {
          let status = if r.units <= before.available { "Held" } else { "Short" }
          Ticket { order: r.order, units: r.units, status: status }
        } else { old }
      Cancel(_) => if matchingHold { old with { status: "Cancelled" } } else { old }
      Fulfil(_) => if matchingHold { old with { status: "Fulfilled" } } else { old }
    }
  }

  on Reserve(e) {
    let old = current(before, e.desk)
    ensures e.order > old.order && old.status == "Held" => after.result == "Busy"
  }

  on Cancel(e) {
    ensures e.order != current(before, e.desk).order => after.result == "Unknown"
  }
}
```

`view` means the current committed public projection. In this warehouse each event commits separately, so `before` and `after` are that projection on either side of the event. `on input(e)` covers each Reserve, Cancel and Fulfil, including an event that changes nothing. `on init` sees the first public record. Inside a claim `=>` means implication. All matching rules apply together. Changing a field the contract never mentions is allowed if the other claims still hold.

**What CI supplies.** Establish total equals initial on creation. Suppose it holds for any admitted snapshot. Examine each event, including every unchanged outcome. For a successful cancellation the held ticket's quantity moves from the sum of holds to available, so the final total stays the same. Since the quantities are nonnegative and initial fits, this also gives a bound for the checked addition. The compiler still needs a separate proof for any temporary expression, such as adding one before subtracting it. Each event leaves a state satisfying the same equation. By induction all finite prefixes do. The warehouse may remain open indefinitely.

**Why add movement?** [One edit](../04-bench/exp17-computation/review.md#2-a-shipment-that-restocks-the-shelf) returned a shipped item to available stock. Both versions said Fulfilled and met the original proposal, including the equation and Busy rule. The second desk could reserve the same unit again. The movement rule catches this even if the answer string stays correct. The two equalities about the other desk protect an unrelated customer.

**Why name every ticket transition?** A [false cancellation](../04-bench/exp17-computation/strength.md#can-we-fix-stock-without-specifying-every-answer) kept the old count and the old hold together. Movement and conservation still passed. The `match` above states what replaces the addressed ticket, including when it stays unchanged. A newer order at a busy desk and cancellation of an unknown order both leave the tickets untouched. The separate reply rules still require Busy and Unknown.

**What remains a choice?** The [Dafny experiment](../04-bench/exp17-computation/strength.md#can-we-fix-stock-without-specifying-every-answer) proved that the same starting inventory and the same requests determine both counts and both tickets after every step. This holds even when the last reply differs. The proof deliberately allows Conflict to become Duplicate. A caller who relies on that distinction needs another rule or an independent expectation. If the reply changes the customer's next request, the two input histories can diverge. The independent data rules took 41 lines of Dafny before naming which fields to compare or checking replies. Specifying the complete answer took 52 for 65 lines of corresponding Gamma logic. These counts exclude proof code.

The earlier [reusable induction](../04-bench/exp17-computation/step.dfy.in) proved conservation on two one-state machines. The direct public-view contract here is a design choice. The underlying proofs still use an experimental translation and hand-written Dafny.

## 3. Payout

**Implemented subset.** [The executable trial](../04-bench/exp18-prototype/README.md#payout) checks the current payment ceiling and a fifth request. It exercises all six orders of the three healthy inputs. The additional order fields and trace syntax below remain proposals.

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

  state Checking(jobs) expires after 30s => CheckExpired {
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

  state WaitingApproval(checks) expires after 24h => ApprovalExpired {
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

There are two timing rules here. `after 5s` makes a retry eligible. Service can be late. The proposed `expires after` makes a deadline take precedence at the next decision, even if the timer worker is late. At or past the deadline the dispatcher runs expiry first, then rechecks the incoming input against the resulting state. This applies to the 30-second check join and to the 24-hour approval wait. `enter` fixes the deadline. `stay`, including an invalid approval, leaves it alone. This explicit difference matters because [an ordinary timer can lose to a late approval](../journal/2026-12-19-the-clock-and-the-pump.md).

Give competing inputs a durable order per request. At the join, replay earlier deferred approvals in that order before admitting a newer event. The join and replays publish together. The first valid approval opens the payment and records its first command. A cancellation accepted before that wins. Once payment opens, a cancellation is too late. Bound the queue at admission and expose a full queue to the caller. A second scheduling point inside the join could change the answer.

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

The history bindings are evaluated at each relevant step, per instance. A transaction may run several decisions. Check the relevant input and proposed commands at each one. Publish their history in order only on commit. Rollback publishes none of them. A public state invariant observes the committed result. A private condition needed by a replay must hold before that replay, even if the intermediate state is invisible to a caller.

Receipt and lookup facts include their correlated request and key. The notation elides those fields when the correlation is unique. `on send` quantifies over each committed outbox command, including commands on the first transition. `firstSent` includes the current commitment, so retries must preserve the first command's **whole payment**, including the original cutoff. A separate equality pins the first cutoff. The retry rule restricts the history to the interval after the immediately preceding payment request and before the new one. A lookup from two attempts ago cannot justify another attempt.

`sent` counts distinct committed requests per instance, regardless of delivery retries. `received` ranges over accepted, correlated results of this instance. `uncertainPayment` abbreviates “there has been a payment timeout or uncertain crash”. `terminal` means the instance reached a terminal state. `forall r where` binds the payload of a matching public variant.

For a useful review I would also require the rules at the service boundary. The examples below distinguish a runtime gate from proof-only annotations. A failed gate blocks the action and reports the failure. A failed gate on an already committed payment cannot silently abandon the pending obligation.

```gamma
boundary Payout {
  on submit(q) {
    eventually (wasAdmitted(q) && outcome(q) is Paid) under HealthySubmission(q)
  }

  on requestCancel(q) {
    ensures acceptedCancel(q) == cancellable(q)
  }

  on acceptedCancel(q) {
    eventually outcome(q) is Cancelled under WorkerProgress, CheckDrainProgress
  }

  on report(q, revision, answer) {
    ensures wasAdmitted(q) && answer == viewAt(q, revision)
  }

  invariant calls: issued(Bank.pay) <= 5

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
    invariant forall r where outcome(order) == Paid(r) =>
      exists entry in postings where entry.receipt == r
  }
}
```

The boundary can observe a submission **before a machine exists**. `q` denotes the caller's original order, including its scoped identifier. `wasAdmitted(q)` records admission of that very order. `outcome(q)` is the status available to the caller for that order. It starts absent. The promise requires a result available for retrieval even if the caller has disconnected. The ledger audit checks the receipt.

For an authenticated cancellation at its place in the durable input order, `cancellable` means that the order is live, the check or approval window is still open, and no earlier failure, expiry, cancellation or payment opening has won. Reconstruct this from the ordered evidence. `acceptedCancel` records the business decision for that particular input. Checking both directions prevents a program from meeting the progress rule by refusing all cancellations. A transport acknowledgement alone establishes neither admission nor cancellation.

`report` observes a status actually returned to the caller. Admission errors are a separate response. `viewAt` reads the committed revision used to produce the answer, including the request identity. It checks agreement at that revision. It gives no freshness guarantee. In [a two-caller control](../04-bench/exp17-computation/review.md#who-got-the-receipt), swapping only the receipts presented to callers left every database entry unchanged.

`HealthySubmission(q)` fixes an eligible fresh order, available capacity, one timely valid approval and no cancellation. It gives workers prompt opportunities to act and fixes external service times well within the stated deadlines. If the code stalls, the schedule still counts. Checks pass if requested. The bank would settle and return the matching receipt on a timely request. Include every permitted placement of the approval relative to the two replies. Eligibility and validity come from the caller's requirements. Assuming the application admitted the order, handled the approval or asked the bank would remove precisely the runs in question.

`issued` counts actual mutating adapter calls per scoped request, including retries inside the transport. The adapter must reserve the right to issue at most once per durable command and expose every call. A crash can spend that right without issuing. A network copy is a separate event. Without such evidence the call bound remains open even with a proof of the command bound.

`committed` refers to the durable command being issued and `admitted` to a separately retained original order. The first send time uses the same decision clock as the calculation of the cutoff. Expiry before issuance records Expired for the corresponding attempt. Corrupt data must quarantine the work for recovery and prevent issuance. A rejection is observable. CI should test the error paths as well as the green one.

`audit` evaluates independent provider evidence at a consistent observation point. It needs complete records through that point. Account for every entry in the audited scope before grouping by request. A debit under the wrong key must not disappear from the audit. An unavailable or lagging feed, or a missing link between operation and entry, leaves the result open. It establishes facts about the observed history. It cannot rule out a future late copy.

**Five committed requests is a different claim from one actual debit.** To argue for uniqueness, the bank must atomically bind key to intent, reject expired copies at acceptance, and deduplicate for at least the agreed retention window. The proposed six-day cutoff assumes a bank retaining keys for at least seven days, compatible clocks or a safety margin and no outside reuse. Paid and Found must refer to this operation. Fatal on the first attempt must rule out a posting by any copy of that attempt. Fatal on a retry says nothing about an earlier uncertain request. Without those commitments, keep the ledger claim conditional and reconciliation explicit.

`WorkerProgress` requires eventual recovery, advancing time, service of pending work, replies or timeout, and ability to commit a required handoff. `CheckDrainProgress` requires eventual final cancellation evidence under repeated requests. Neither requires a human to approve. Progress permits expiry or review. The three witnesses ask for actual paths, including one that reaches the fifth request. A witness of success cannot establish that every eligible approval will be paid.

The [earlier caller contract](payout-contract.md) already required healthy success. I dropped it from the first sketch. In [six concrete schedules](../04-bench/exp17-computation/review.md#3-payout-can-succeed-and-still-lose-an-approval), replacing `defer` with `ignore` kept a successful witness and lost four payments. The [observer experiment](../04-bench/exp17-computation/review.md#what-the-observer-can-see) starts after creation and tests just those schedules. The stronger, submission-level claim above remains open.

Keep the rest of the caller requirements in force, including the first eligible approval, no later posting or live job after a definitive negative, and no further automatic payment after handoff. A replacement still owes these checks, the [existing policy's witnesses](../04-bench/exp2-payout/payout.policy), verified subprotocols and live upgrades. A guarantee that assumes an honest final negative must say who can rule out every delayed copy.

## What CI owes the reader

For both a loop and a machine, the checker asks whether entry establishes the invariant and whether a legal step from a state satisfying it preserves it. For a loop the checker also proves that stopping implies the promised result and that continuing decreases the measure. For a machine, it checks the public response to each event, even an event that leaves the state unchanged. A machine only owes progress when the owner asks for it.

The owner's claim can be true without being strong enough to use as the induction hypothesis. Imagine entering RetryWait with five requests already committed. The public bound still holds. An on-time retry would break it. [The actual argument](verification-core/payout.md#4-prove-the-bound-by-induction) also proves that the saved count equals the number committed and that RetryWait is entered with at most four. A checker can try to infer those facts. It must prove them, ask the programmer for help or leave the result open.

I would give each claim a result with its scope. Below is an illustrative report layout, **not output from the proposed language**.

| Claim | Appropriate evidence | What would leave it open |
| --- | --- | --- |
| `lowerBound` returns the first legal index | Deductive proof on every sorted input of representable length, plus evidence that public entry checks or preserves sortedness | An unchecked caller, a missing termination argument or a collection operation with unknown semantics |
| Stock equals the original batch | Initial and preservation proofs over exact event semantics, followed by induction | An unmodelled handler, a migration that can violate the equation or a store that can admit arbitrary state |
| A busy desk answers Busy | A before/after property of the public answer plus a separately written SQLite expectation | A projection that hides or rewrites the answer |
| Payout commits at most five payment commands | A bound on the number of matching outbox insertions in the decision graph and a replay reaching five | Counting only a mutable application field |
| Every eligible order is paid under the healthy profile | Observe offers independently, justify the validation branch and check all schedules in scope | A test that starts only when the program chooses to open the payment |
| Payout reaches a terminal outcome | Temporal check with explicit schedules, bounds, failure choices and progress assumptions | A fair retry cycle, a missing branch of the drain protocol, or an unjustified assumption |
| One bank posting | Independent ledger observations for a named period. A universal claim also needs a provider model and a demonstrated connection to the provider. | Only local command data, a partial audit, or delayed copies that can outlive deduplication |

### Could the answer still change?

For a deterministic decision, let `C(x,y)` mean the independent contract permits answer `y` for input and prior state `x`. Ask for two permitted answers that disagree on a field the caller cares about.

```text
eligible(x) and C(x,y) and C(x,z) and observed(y) != observed(z)
```

Use a reachable input first. Leave the implementation's assignments out of `C`. An example is a question for the owner, since the difference might be intentional. Two permitted replies do not establish that either will be produced. Failure to find a difference on a sample establishes very little. Even a proof of uniqueness needs separate evidence that legal inputs exist and have an answer. If the customer cares about a later decision, compare histories. For a bank-supplied receipt ask if the answer agrees with that bank's response. Different receipts on different runs are legitimate.

For the [paired warehouse proof](../04-bench/exp17-computation/strength.md#can-we-fix-stock-without-specifying-every-answer), the two prior records can already differ in their replies. The stronger question asks whether two steps starting with equal inventory and the same request can end with different inventory. Ruling that out means that a difference in replies cannot change the next stock decision on those same inputs.

I would make this an optional review aid. The [warehouse trial](../04-bench/exp17-computation/strength.md#a-unique-answer-can-still-be-wrong) also changed code and contract together. Both conformance and uniqueness passed. A pre-existing test disagreed. Show changes to the rules, the projection, the eligible inputs, assumptions and any helpers they depend on, even if the text of the contract is unchanged. Keep independent expectations and comparison with the previous release.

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

In [the validator control](../04-bench/exp17-computation/review.md#identical-model-opposite-answer), changing a helper made epoch 1 invalid. The exported TLA+ and configuration stayed identical. Both branches were always possible in the model. A result restricted to one branch must name the caller inputs, the checked guard, the imported definitions and the source branch it uses. Changing those dependencies reopens the result. An unexplained numerical branch index is insufficient.

I'd keep arithmetic and implication solving behind the compiler. Dafny is a useful experimental backend here. Lean can independently check mathematical lemmas or evidence about an exported graph. Neither a generated proof nor a second solver establishes by itself that the runtime executed the same decisions.

## What changed

| Earlier finding | What still holds | What this adds |
| --- | --- | --- |
| [Functions, tasks and explicit machines](decision-core.md) can describe the same durable decisions. | Keep explicit state where waits, cancellation and ownership matter. A task remains useful if its expansion preserves that behaviour. | Local iteration has a separate execution rule. No outbox, scheduler or recovery record for a binary search iteration. |
| [The verification core](verification-core/adoption.md) can prove bounds and find arithmetic failures without a business policy. | Keep those automatic checks. The five-request proof already exists for the current Payout. | A small owner equation can give a meaning to several arithmetic operations together. It can catch lost stock even when every calculation fits. |
| [The frozen comparison](../04-bench/exp16-transfer/README.md) replayed differences on 15 of 15 selected faulty edits. | Comparison remains useful when nobody has written a rule. A deliberate edit can obscure another change. | A property like conservation applies to the first release and can survive intentional changes without a reference executable. |
| [The computation study](computation.md) demonstrated an external deductive translation. | The original function bodies and one-state update model were enough for the particular proofs. The translation remains a trust boundary. | This document proposes where the claims live in Gamma, who checks calls, and how they compose with machines, time and provider evidence. |

The mathematical idea is ordinary induction. Its value here is how little of the argument the application author might have to write. The two-machine result supports generating conservation arguments for that family. It gives no general method for discovering desired outcomes. The warehouse rules were written after seeing the faults. The new direct source syntax, the stronger approval and payment interfaces, the typed connection between execution and proofs, and the proposed CI report remain designs.

**Keep the machine model and the existing release checks. Defer a rewrite.** The [decision brief](computation.md#which-part-earned-its-place) explains why. The next test is whether the compiler can connect a checked local function to the next durable decision without asking the author to write that decision twice.
