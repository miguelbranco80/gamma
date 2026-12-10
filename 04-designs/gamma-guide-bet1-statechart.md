# `γ` Guide — Bet 1: Minimal Statecharts + P Discipline

> **Status:** Design Candidate 1 (pre-implementation, illustrative syntax — not yet compiled). Compare side-by-side with [Bet 2: Synchronous Direct Flow](gamma-guide-bet2-syncflow.md) and the taxonomy in [02-studies/execution-models.md](../02-studies/execution-models.md).

`γ` is a small language for the **stateful, durable, and distributed control plane** of a system — the 5–15% of code where crashes, timeouts, retries, cancellations, and live upgrades live.

You keep your HTTP handlers, UI, SQL drivers, and SDKs in TypeScript or Rust. You write your core state machines in `.gamma` files and compile them into clean TS or Rust plus a ~200-line runner, a deterministic fault simulator, and a TLA+ / Lean 4 model.

**Four rules define Bet 1:**
1. **Values are immutable.** No shared mutable memory, no `null`, no hidden aliasing.
2. **Nothing blocks.** Every step is an atomic function `(State, Event) → (NextState, Commands)`.
3. **Every external interaction is declared.** Timeouts, crash ambiguity (`UncertainCrash`), and fencing epochs live in the types.
4. **Every durable state is named and versioned.** Live `v1 → v2` upgrades are total, compiler-checked functions.

---

## 1. The language in 16 keywords

| Keyword | Meaning |
| --- | --- |
| `module` | Declares a compilation unit and its namespace. |
| `type` | Declares a data type (record, enum, alias, or narrow refinement). |
| `sealed` | Marks a type constructible **only** inside its defining module. |
| `external` | Declares an external boundary (SDK, DB, peer RPC) with its failure modes. |
| `state` | Declares a versioned set of durable states (`state v1 { ... }`). |
| `group` | Encloses substates that share common transitions (e.g. `on Cancel`) and exit cleanup. |
| `parallel` | Declares concurrent child obligations inside a state; exiting cancels & drains any live child. |
| `migrate` | Total function upgrading every suspended `v1` state into a `v2` state. |
| `machine` | Declares the transition logic for a module’s state machine. |
| `on` | Matches `(State, Event)` (or a `group` + `Event`) to define an atomic transition. |
| `enter` | Transitions to a new durable state (atomically persisting it and cancelling old state timers). |
| `stay` | Remains in the current durable state (optionally with updated fields). |
| `issue` | Emits an asynchronous command (child spawn, `external` call, reply) to the host runner. |
| `after` | Attaches a state-bound timer (`after 24h => Event`) that auto-cancels on state exit. |
| `defer` / `ignore` | Explicitly postpones an event until the next state change (`defer`), or drops it (`ignore`). |
| `contract` | Small human-owned block: safety invariants, liveness goals, assumptions, and scenarios. |

---

## 2. Types

`γ` has a small, strict value type system with zero `null` and zero ambient mutation.

### Primitives
`Bool`, `Int`, `Nat` (non-negative integer), `String`, `Bytes`, `Duration` (`500ms`, `10s`, `24h`), `Instant` (monotonic timestamp). Floats are excluded from durable control-plane state to keep replay deterministic.

### AND types (records) and OR types (tagged enums)
Records combine fields (**AND**); enums pick one tagged variant (**OR**) and require exhaustive `match`:

```gamma
// Record (AND type)
type Request {
  id:     RequestId
  amount: Amount
}

// Tagged enum (OR type)
type CheckResult = Pass | Fail(String)
```

### Narrow types (refinements)
Boundary invariants are checked statically (or validated once at the host boundary):

```gamma
type RequestId = String where self.len > 0
type Amount    = Int    where self > 0
type Timeout   = Duration where self > 0ms && self <= 60s
type Epoch     = Nat
```

### Deterministic collections
`List<T>`, `Set<T>`, and `Map<K, V>` are pure persistent values with deterministic iteration order (sorted keys), so replay and model checking never depend on hash randomization.

### Two special modifiers: `sealed` and `@linear`
- **`sealed type`:** Only functions inside the declaring module can construct it. Neither sibling `.gamma` modules nor host TS/Rust can forge one:
  ```gamma
  module Approval {
    pub sealed type ApprovedToken { req: RequestId, approver: String, epoch: Epoch }

    pub fn verify(req: RequestId, approver: String, sig: Bytes, epoch: Epoch)
        -> Ok(ApprovedToken) | Err(AuthError) { ... }
  }
  ```
- **`@linear`:** An obligation handle (a spawned child, an in-flight batch entry, a lock) that **must be consumed exactly once** on every path — normal exit, error, timeout, or cancel. Because every unfinished obligation is visible in the state, the compiler derives `wake()` mechanically.

---

## 3. External boundaries (`external`)

A `.gamma` module has zero ambient I/O, clock, or randomness. Anything outside the machine must be declared in an `external` block:

```gamma
external Bank {
  // Non-recoverable external effect: compiler requires `timeout`, an idempotency `key`,
  // and explicit handling of `TimedOut | UncertainCrash`.
  payout(token: ApprovedToken, amount: Amount, key: String, timeout: Timeout)
    -> Ok(ReceiptId) | Retryable(String) | Fatal(String) | TimedOut | UncertainCrash

  // Read-only reconciliation lookup
  lookup(key: String, timeout: Timeout)
    -> Found(ReceiptId) | NotFound | Retryable(String) | TimedOut
}
```

For distributed shared state, a `fenced` external operation requires a monotonic `Epoch` and forces a `StaleEpoch(Epoch)` branch:

```gamma
external LeaseStore {
  fenced cas(epoch: Epoch, holder: NodeId, timeout: Timeout)
    -> Ok(Epoch) | StaleEpoch(Epoch) | TimedOut | UncertainCrash | Fatal(String)
}
```

---

## 4. How Bet 1 executes (no `await`, no surprise events)

A machine sits idle in one durable `state` until the host runner delivers an `Event` (a signal, timer expiry, child completion, or `external` reply).

1. **One atomic reaction:** `on State + Event` runs pure logic, updates state via `enter` or `stay`, and emits zero or more `issue` commands.
2. **State-bound timers (`after`):** Entering a state with `after 24h => ApprovalExpired` arms a timer. Leaving that state cancels it automatically (Erlang `gen_statem` semantics).
3. **Shared `group` transitions & exit cleanup:** Wrapping substates in `group Active { on Cancel => ... }` lets every substate inherit `Cancel`. Exiting a `parallel` state automatically emits cancel-and-drain for any child still running.
4. **Exhaustive event discipline (AWS P):** Every event that can arrive in a state must be handled (`on`), postponed until state change (`defer`), or explicitly dropped (`ignore`). Unhandled events are a compile error.

---

## 5. Complete Example 1: Durable Payout Flow (with `v1 → v2` upgrade)

```gamma
module PayoutFlow
version 2

use Approval::{ApprovedToken}

// ------------------------------------------------------------------
// 1. Durable states + live v1 -> v2 migration
// ------------------------------------------------------------------
state v1 {
  Checking        { req: RequestId, amount: Amount }
  WaitingApproval { req: RequestId, amount: Amount }
  Paying          { req: RequestId, amount: Amount, token: ApprovedToken }
  Reconciling     { req: RequestId, amount: Amount, token: ApprovedToken }
  RetryWait       { req: RequestId, amount: Amount, token: ApprovedToken }
  Paid            { req: RequestId, receipt: ReceiptId }
  Rejected        { req: RequestId, reason: String }
  Cancelled       { req: RequestId }
}

state v2 {
  Checking        { req: RequestId, amount: Amount }
  WaitingApproval { req: RequestId, amount: Amount, notes: Option<String> }
  Paying          { req: RequestId, amount: Amount, token: ApprovedToken, key: String }
  Reconciling     { req: RequestId, amount: Amount, token: ApprovedToken, key: String }
  RetryWait       { req: RequestId, amount: Amount, token: ApprovedToken, key: String }
  Paid            { req: RequestId, receipt: ReceiptId }
  Rejected        { req: RequestId, reason: String }
  Cancelled       { req: RequestId }
}

migrate v1 -> v2 {
  Checking(c)        => Checking(c)
  WaitingApproval(w) => WaitingApproval { ..w, notes: None }
  Paying(p)          => Paying      { ..p, key: derive_key("payout", p.req) }
  Reconciling(p)     => Reconciling { ..p, key: derive_key("payout", p.req) }
  RetryWait(p)       => RetryWait   { ..p, key: derive_key("payout", p.req) }
  Paid(x)            => Paid(x)
  Rejected(x)        => Rejected(x)
  Cancelled(x)       => Cancelled(x)
}

// ------------------------------------------------------------------
// 2. Machine transitions (zero blocking, every event accounted for)
// ------------------------------------------------------------------
machine PayoutFlow uses Bank {
  on Start(req: RequestId, amount: Amount) =>
    enter Checking { req, amount }

  // Superstate: shared Cancel transition across both Checking and WaitingApproval
  group Active {
    on Cancel(s) => enter Cancelled { req: s.req }

    // Orthogonal parallel children: exiting Checking auto-cancels & drains any live child
    state Checking(c)
      parallel {
        budget:     Child(BudgetCheck, c.req)
        compliance: Child(ComplianceCheck, c.req)
      }
      after 30s => CheckTimedOut
    {
      defer Approve // early approval waits cleanly until WaitingApproval

      on parallel_done(Pass, Pass) =>
        enter WaitingApproval { req: c.req, amount: c.amount, notes: None }

      on parallel_any(Fail(why)) =>
        enter Rejected { req: c.req, reason: why } // sibling drained automatically

      on CheckTimedOut =>
        enter Rejected { req: c.req, reason: "checks_timed_out" }
    }

    state WaitingApproval(w)
      after 24h => ApprovalExpired
    {
      on Approve(who: String, sig: Bytes) =>
        match Approval::verify(w.req, who, sig, current_epoch()) {
          Ok(token) => {
            let key = derive_key("payout", w.req)
            issue Bank.payout(token, w.amount, key, timeout: 10s)
            enter Paying { req: w.req, amount: w.amount, token, key }
          }
          Err(_) => stay w
        }

      on ApprovalExpired =>
        enter Rejected { req: w.req, reason: "approval_expired" }
    }
  }

  state Paying(p) {
    ignore Cancel // too late to cancel once external payout is in flight

    on Bank.payout::Ok(receipt)  => enter Paid     { req: p.req, receipt }
    on Bank.payout::Fatal(why)   => enter Rejected { req: p.req, reason: why }
    on Bank.payout::Retryable(_) => enter RetryWait(p)
    on Bank.payout::TimedOut | Bank.payout::UncertainCrash => {
      issue Bank.lookup(p.key, timeout: 10s)
      enter Reconciling(p)
    }
  }

  state Reconciling(p) {
    ignore Cancel
    on Bank.lookup::Found(receipt) => enter Paid { req: p.req, receipt }
    on Bank.lookup::NotFound | Bank.lookup::Retryable(_) | Bank.lookup::TimedOut =>
      enter RetryWait(p)
  }

  state RetryWait(p) after 1s => RetryNow {
    ignore Cancel
    on RetryNow => {
      issue Bank.payout(p.token, p.amount, p.key, timeout: 10s)
      enter Paying(p)
    }
  }
}

// ------------------------------------------------------------------
// 3. Human-owned contract (CODEOWNERS-protected)
// ------------------------------------------------------------------
contract {
  invariant no_payout_without_approval:
    always (in Paying || in Paid ==> state.token.is_some())

  invariant no_terminal_with_live_children:
    always (is_terminal() ==> live_children() == 0)

  invariant at_most_once_payout:
    always (trace.count(Bank.payout.committed) <= 1)

  liveness eventual_settlement:
    always (in Paying ~> (in Paid || in Rejected))

  assumes A1_atomic_store:    "Host commitState is atomic and survives crash."
  assumes A2_idempotent_bank: "Bank.payout deduplicates identical keys."

  scenario cancel_mid_checks {
    given  Start("r1", 500)
    when   ChildDone(budget, Pass), Cancel
    expect ChildCancelled(compliance), in Cancelled("r1"), trace.never(Bank.payout)
  }

  scenario crash_during_payout_reconciles {
    given  in Paying("r2", key = "payout:r2")
    when   InjectCrashAfterExternalBeforeCommit, Reopen
    expect in Paid("r2"), trace.count(Bank.payout.committed) == 1
  }
}
```

---

## 6. Example 2: Reactive protocols (where Bet 1 shines brightest)

Bet 1 handles event-multiplexing protocol engines with zero awkwardness because overlapping events are first-class:

### Pi Durable `Writer` (group commit with overlapping `Enqueue` + `Receipt`)

```gamma
state WriterV1 {
  Idle
  Flushing {
    in_flight: List<@linear AdmittedPart>
    queued:    List<@linear AdmittedPart> // new arrivals admitted while flush runs!
    receipts:  Set<PartIdx>
  }
}

machine Writer uses Storage {
  on Idle + Enqueue(part) => {
    issue Storage.write_batch([part])
    enter Flushing { in_flight: [part], queued: [], receipts: {} }
  }

  state Flushing(f) {
    on Enqueue(part) => stay { ..f, queued: f.queued.push(part) }
    on Storage.Receipt(idx) => stay { ..f, receipts: f.receipts.insert(idx) }
    on Storage.Done(outcome) => {
      // Compiler law: every @linear part in `f.in_flight` must be settled (resolved or rejected)
      // in order before leaving Flushing; cannot return to Idle with unsettled handles.
      settle_batch(f.in_flight, f.receipts, outcome)
      match f.queued {
        []   => enter Idle
        next => { issue Storage.write_batch(next); enter Flushing { in_flight: next, queued: [], receipts: {} } }
      }
    }
  }
}
```

### Brooker’s Fenced Lease Client

```gamma
state LeaseV1 {
  Idle
  Renewing  { epoch: Epoch, sent_at: Instant }
  Active    { epoch: Epoch, valid_until: Instant }
  Uncertain { suspect_epoch: Epoch }
  Expired   { last_seen: Epoch }
}

machine LeaseClient uses LeaseStore {
  state Renewing(r) {
    on LeaseStore.cas::Ok(next)               => enter Active    { epoch: next, valid_until: r.sent_at + ttl }
    on LeaseStore.cas::StaleEpoch(seen)       => enter Expired   { last_seen: seen }
    on LeaseStore.cas::TimedOut | UncertainCrash => enter Uncertain { suspect_epoch: r.epoch }
    on LeaseStore.cas::Fatal(_)               => enter Expired   { last_seen: r.epoch }
  }
}
```

---

## 7. Embedding in TypeScript / Rust & CLI

`gamma build` generates zero-VM host code + a tiny ~200-line runner that drives `loadState`, `commitState`, timers, and `external` leaves against your existing SQLite / Postgres / DynamoDB / Stripe SDK:

```ts
// TypeScript host — dumb physical leaves only, zero retry loops or #inFlight flags
import { createPayoutFlow, type PayoutFlowHost } from "./generated/payout_flow.ts";

const host: PayoutFlowHost = {
  loadState:   (id) => sqlite.load(id),
  commitState: (id, ver, bytes) => sqlite.atomicSwap(id, ver, bytes),
  bankPayout:  ({ amount, key, timeoutMs }) => stripe.payouts.create({ amount }, { idempotencyKey: key, timeout: timeoutMs }),
  bankLookup:  ({ key, timeoutMs }) => stripe.payouts.lookupByKey(key, { timeout: timeoutMs }),
};

export const flow = createPayoutFlow(host);
// `flow.wake()` is compiler-generated from live states, timers, and @linear obligations
```

Four commands fit into standard editor, `npm` / `cargo`, and CI workflows:
- `gamma check` (< 1s): types, refinements, `@linear` discharge, exhaustive events (`on`/`defer`/`ignore`), `sealed` tokens, total `migrate`.
- `gamma build --target ts|rust`: emits host module, opaque branded types, host adapter interface, and generated runner.
- `gamma test`: runs intent scenarios + auto-generated deterministic fault simulator (crashes, torn writes, `TimedOut`, `UncertainCrash`, `Cancel`, `v1 → v2`) + 1-line mutant gate.
- `gamma verify`: exports & checks TLA+ / Lean 4 safety + temporal liveness (`P ~> Q`), audits zero axioms/cheats, and validates real integration traces (`B_impl ⊆ B_spec`).

---

## 8. Honest trade-offs of Bet 1

- **Where Bet 1 wins:** Zero hidden compiler-synthesized stack frames; trivial `v1 → v2` migrations; exact 1-to-1 TLA+/Lean transition relation; handles both reactive engines (`Writer`, `TaskScheduler`, Raft/leases) and durable workflows with one tiny mechanism.
- **Where Bet 1 costs more:** Long linear 10-step workflows require naming each state and carrying shared fields forward (though `group` + `parallel` + `after` remove most of classic FSM pain). If real code later hits workflow verbosity, direct-style `flow` blocks ([Bet 2](gamma-guide-bet2-syncflow.md)) can be added in `γ1` as pure compiler sugar lowering straight into Bet 1’s exact state IR.
