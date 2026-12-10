# `γ` Guide — Bet 2: Synchronous Direct Flow (Céu / Esterel Style)

> **Status:** Design Candidate 2 (pre-implementation, illustrative syntax — not yet compiled). Compare side-by-side with [Bet 1: Minimal Statecharts + P Discipline](gamma-guide-bet1-statechart.md) and the taxonomy in [02-studies/execution-models.md](../02-studies/execution-models.md).

`γ` is a small language for the **stateful, durable, and distributed control plane** of a system — the 5–15% of code where crashes, timeouts, retries, cancellations, and live upgrades live.

You keep your HTTP handlers, UI, SQL drivers, and SDKs in TypeScript or Rust. You write your core workflows and protocols as straight-line `.gamma` flows; the compiler flattens them into a **deterministic finite automaton (DFA)** emitted as clean TS or Rust plus a ~200-line runner, a deterministic fault simulator, and a TLA+ / Lean 4 model.

**Four rules define Bet 2:**
1. **Values are immutable.** No shared mutable memory, no `null`, no hidden aliasing.
2. **Synchronous, run-to-completion reactions.** Code runs sequentially between `await` points — zero locks, zero preemptive thread races (Esterel / Céu semantics).
3. **Concurrency is lexically scoped.** `par`, `race`, and `watching` guarantee deterministic cancellation and `finalize` cleanup when any branch exits.
4. **Durable pauses are explicitly named checkpoints.** Every `checkpoint` has a typed, versioned frame so `v1 → v2` upgrades stay compiler-checked instead of breaking silently on refactor.

---

## 1. The language in 16 keywords

| Keyword | Meaning |
| --- | --- |
| `module` | Declares a compilation unit and its namespace. |
| `type` | Declares a data type (record, enum, alias, or narrow refinement). |
| `sealed` | Marks a type constructible **only** inside its defining module. |
| `external` | Declares an external boundary (SDK, DB, peer RPC) with its failure modes. |
| `flow` | Declares a durable, reactive control-plane procedure compiled into a flat state machine. |
| `checkpoint` | Names a durable suspension boundary and its versioned saved state (`checkpoint Paying@v2`). |
| `migrate` | Total function mapping every suspended `v1` checkpoint frame into a valid `v2` checkpoint. |
| `await` | Suspends the current trail until a signal, timer, child, or `external` call completes. |
| `par` | Runs two or more trails concurrently until **all** finish (`par/and`). |
| `race` | Runs two or more trails concurrently; the first to finish **aborts** the rest (`par/or`). |
| `watching` | Runs a block; if the watched event fires at any `await`, aborts the block cleanly. |
| `after` | Creates a deterministic duration timer (`await after(24h)`), auto-cancelled if aborted. |
| `finalize` | Guaranteed unwind cleanup attached to a resource/child when its enclosing `race`/`watching` aborts. |
| `loop` | Structured loop (must contain at least one `await` or bounded counter — prevents infinite synchronous spins). |
| `return` | Exits the `flow` with a terminal outcome (unwinding all active `finalize` handlers first). |
| `contract` | Small human-owned block: safety invariants, liveness goals, assumptions, and scenarios. |

---

## 2. Types (identical to Bet 1)

`γ` uses the same small, strict value type system regardless of execution model:

- **Primitives:** `Bool`, `Int`, `Nat`, `String`, `Bytes`, `Duration`, `Instant` (no `null`, no floats).
- **AND types (records):** `type Request { id: RequestId, amount: Amount }`
- **OR types (tagged enums + exhaustive `match`):** `type CheckResult = Pass | Fail(String)`
- **Narrow types (refinements):**
  ```gamma
  type RequestId = String   where self.len > 0
  type Amount    = Int      where self > 0
  type Timeout   = Duration where self > 0ms && self <= 60s
  type Epoch     = Nat
  ```
- **Deterministic collections:** `List<T>`, `Set<T>`, `Map<K, V>` with deterministic sorted iteration.
- **`sealed type`:** Constructible only inside its declaring module (e.g. `Approval::ApprovedToken`).
- **`@linear`:** Used for dynamic obligations that escape a single lexical `par`/`race` block (such as an in-flight batch queue in a group-commit writer). Lexical children spawned inside `par`/`race` are automatically discharged via `finalize`.

---

## 3. External boundaries (`external`, identical to Bet 1)

Zero ambient I/O, clock, or randomness. Every external call is explicitly declared with its physical failure modes:

```gamma
external Bank {
  payout(token: ApprovedToken, amount: Amount, key: String, timeout: Timeout)
    -> Ok(ReceiptId) | Retryable(String) | Fatal(String) | TimedOut | UncertainCrash

  lookup(key: String, timeout: Timeout)
    -> Found(ReceiptId) | NotFound | Retryable(String) | TimedOut
}

external LeaseStore {
  fenced cas(epoch: Epoch, holder: NodeId, timeout: Timeout)
    -> Ok(Epoch) | StaleEpoch(Epoch) | TimedOut | UncertainCrash | Fatal(String)
}
```

---

## 4. How Bet 2 executes (and how `v1 → v2` stays safe)

1. **Deterministic run-to-completion:** When an event arrives, the generated runner executes active trails synchronously until every live trail hits an `await` or returns. No preemptive interleaving exists inside a reaction.
2. **Lexical cancellation:** When a `race` branch wins or a `watching` event fires, the compiler unwinds every losing trail’s `finalize` action (cancelling timers and draining child tasks) deterministically before proceeding.
3. **Explicit checkpoint frames (avoiding hidden-stack upgrade bugs):** In naive `async` languages, renaming a local variable or adding an `await` silently corrupts persisted `v1` frames. In Bet 2, **every durable `await` must sit inside a named `checkpoint`**, and any `checkpoint` containing more than one `await` assigns a stable sub-tag (`@send`, `@lookup`, `@backoff`). The compiler checks that `migrate v1 -> v2` covers every lowered checkpoint frame totally.
4. **Derived `wake()`:** Because the compiler flattens the flow into a finite automaton of active trails and timers, `wake()` is derived mechanically.

---

## 5. Complete Example 1: Durable Payout Flow (with `v1 → v2` upgrade)

Compare how compact `Checking`, cancellation, and `Paying` become in straight-line synchronous style:

```gamma
module PayoutFlow
version 2

use Approval::{ApprovedToken}

type Outcome =
  | Paid      { req: RequestId, receipt: ReceiptId }
  | Rejected  { req: RequestId, reason: String }
  | Cancelled { req: RequestId }

// ------------------------------------------------------------------
// 1. Straight-line flow with lexical cancellation & named checkpoints
// ------------------------------------------------------------------
flow PayoutFlow(req: RequestId, amount: Amount) -> Outcome
  uses Bank, Signal<ApprovalEvent>
{
  // Watching Cancel covers BOTH Checking and WaitingApproval in one lexical scope.
  // If Cancel fires at any await inside, all active children & timers unwind via finalize.
  let token = watching Signal::Cancel => return Cancelled { req } {

    // Stage 1: parallel checks + 30s timeout (first to finish aborts & drains the rest)
    let checks = checkpoint Checking {
      race {
        par {
          await child(BudgetCheck, req)     // built-in finalize: cancel_and_drain(child)
        } with {
          await child(ComplianceCheck, req) // built-in finalize: cancel_and_drain(child)
        } => |(b, c)| Done(b, c)
      } with {
        await after(30s) => TimedOut
      }
    }

    match checks {
      Done(Pass, Pass)                      => {}
      Done(Fail(why), _) | Done(_, Fail(why)) => return Rejected { req, reason: why }
      TimedOut                              => return Rejected { req, reason: "checks_timed_out" }
    }

    // Stage 2: wait up to 24h for a valid approval
    let notes: Option<String> = None
    checkpoint WaitingApproval(notes) {
      race {
        loop {
          match await @wait_sig Signal::Approve {
            (who, sig) =>
              if let Ok(tok) = Approval::verify(req, who, sig, current_epoch()) {
                break tok
              }
          }
        }
      } with {
        await after(24h) => return Rejected { req, reason: "approval_expired" }
      }
    }
  }

  // Outside `watching Cancel`: once Paying starts, Cancel is ignored cleanly.
  let key = derive_key("payout", req)

  // Stage 3: non-recoverable payout with explicit sub-labels for crash-safe v1 -> v2
  checkpoint Paying(token, key) {
    loop {
      match await @send Bank.payout(token, amount, key, timeout: 10s) {
        Ok(receipt)  => return Paid     { req, receipt }
        Fatal(why)   => return Rejected { req, reason: why }
        Retryable(_) => await @backoff after(1s)
        TimedOut | UncertainCrash => {
          match await @lookup Bank.lookup(key, timeout: 10s) {
            Found(receipt) => return Paid { req, receipt }
            NotFound | Retryable(_) | TimedOut => await @backoff after(1s)
          }
        }
      }
    }
  }
}

// ------------------------------------------------------------------
// 2. Total v1 -> v2 migration over compiler-checked checkpoint frames
// ------------------------------------------------------------------
migrate v1 -> v2 {
  Checking(c)        => Checking(c)
  WaitingApproval(w) => WaitingApproval { ..w, notes: None }
  Paying@send(p)     => Paying@send    { ..p, key: derive_key("payout", p.req) }
  Paying@lookup(p)   => Paying@lookup  { ..p, key: derive_key("payout", p.req) }
  Paying@backoff(p)  => Paying@backoff { ..p, key: derive_key("payout", p.req) }
}

// ------------------------------------------------------------------
// 3. Human-owned contract (identical semantics to Bet 1)
// ------------------------------------------------------------------
contract {
  invariant no_payout_without_approval:
    always (at Paying || returned Paid ==> frame.token.is_some())

  invariant no_terminal_with_live_children:
    always (is_terminal() ==> live_children() == 0)

  invariant at_most_once_payout:
    always (trace.count(Bank.payout.committed) <= 1)

  liveness eventual_settlement:
    always (at Paying ~> (returned Paid || returned Rejected))

  assumes A1_atomic_store:    "Host commitState is atomic and survives crash."
  assumes A2_idempotent_bank: "Bank.payout deduplicates identical keys."

  scenario cancel_mid_checks {
    given  Start("r1", 500)
    when   ChildDone(budget, Pass), Signal::Cancel
    expect ChildCancelled(compliance), returned Cancelled("r1"), trace.never(Bank.payout)
  }

  scenario crash_during_payout_reconciles {
    given  at Paying@send("r2", key = "payout:r2")
    when   InjectCrashAfterExternalBeforeCommit, Reopen
    expect returned Paid("r2"), trace.count(Bank.payout.committed) == 1
  }
}
```

---

## 6. Example 2: Reactive protocols (where Bet 2 shows its friction)

Now look honestly at what happens when we write an overlapping event multiplexer like **Pi Durable’s `Writer`** in Bet 2:

```gamma
flow Writer() uses Storage, Inbox<@linear AdmittedPart> {
  let mut queued: List<@linear AdmittedPart> = []

  checkpoint Idle {
    loop {
      // Wait for at least one part
      if queued.is_empty() {
        queued = [await @idle Inbox.recv()]
      }

      // Take batch and flush while STILL accepting new Inbox arrivals concurrently!
      let in_flight = queued
      queued = []
      let mut receipts: Set<PartIdx> = {}

      let outcome = checkpoint Flushing(in_flight, queued, receipts) {
        race {
          // Trail 1: wait for storage batch completion
          await @flush_done Storage.write_batch(in_flight)
        } with {
          // Trail 2: continuously drain overlapping Enqueue + Receipt events until Trail 1 finishes
          loop {
            race {
              await @enq Inbox.recv()            => |p|   { queued = queued.push(p) }
              await @rcpt Storage.next_receipt() => |idx| { receipts = receipts.insert(idx) }
            }
          }
        }
      }

      // Compiler verifies every @linear AdmittedPart in `in_flight` is settled here
      settle_batch(in_flight, receipts, outcome)
    }
  }
}
```

And **Brooker’s Fenced Lease Client**:

```gamma
flow LeaseClient(init_epoch: Epoch) uses LeaseStore {
  let mut epoch = init_epoch
  loop {
    let sent_at = now()
    match await @cas LeaseStore.cas(epoch, self_id(), timeout: cfg.cas_timeout) {
      Ok(next)               => { epoch = next; await @sleep after(cfg.renew_interval) }
      StaleEpoch(seen)       => return Expired { last_seen: seen }
      TimedOut | UncertainCrash => return Uncertain { suspect_epoch: epoch }
      Fatal(_)               => return Expired { last_seen: epoch }
    }
  }
}
```

Notice the contrast:
- **Brooker’s `LeaseClient`** is actually super clean in Bet 2!
- **Pi Durable’s `Writer`** works via nested `race` + `loop`, but the shared mutable locals (`queued`, `receipts`) updated across concurrent `race` trails require careful Esterel/Céu causality checks and explicit sub-labels (`@flush_done`, `@enq`, `@rcpt`) — whereas in Bet 1, `Writer` is just a flat 2-state table.

---

## 7. Embedding in TypeScript / Rust & CLI (identical to Bet 1)

From the host’s perspective, Bet 1 and Bet 2 emit the **exact same** TypeScript/Rust interface and ~200-line runner:

```ts
import { createPayoutFlow, type PayoutFlowHost } from "./generated/payout_flow.ts";

export const flow = createPayoutFlow(host);
// Generated runner steps the flattened DFA, persists checkpoint frames, and computes flow.wake()
```

Same four commands: `gamma check`, `gamma build --target ts|rust`, `gamma test`, `gamma verify`.

---

## 8. Honest trade-offs of Bet 2

- **Where Bet 2 wins:** **Unbeatable workflow readability.** `PayoutFlow` reads top-to-bottom like Go; `watching` + `race` + `par` turn cancellation, timeouts, and child cleanup into lexical properties instead of state transitions; linear sagas and simple loops (`LeaseClient`) shrink dramatically.
- **Where Bet 2 costs more:**
  1. **Compiler & proof lowering complexity:** The compiler has to perform Esterel/Céu trail flattening, live-variable frame extraction, and causality analysis for concurrent `race` trails, and prove the lowered DFA matches the source flow semantics.
  2. **Sub-label discipline on upgrades:** Every `await` inside a `checkpoint` (`@send`, `@lookup`, `@backoff`) still leaks into `migrate v1 -> v2`, and changing nesting around `par`/`race` can change the tree of active sub-trails.
  3. **Event-multiplexing protocols (`Writer`, `TaskScheduler`, Raft):** Overlapping events force nested `loop { race { ... } }` patterns where Bet 1’s explicit state table is simpler and easier to audit.
