# `γ` Guide — Bet 2: Synchronous Direct Flow (Céu / Esterel Style)

> **Status:** Design Candidate 2 (pre-implementation, illustrative syntax — not yet compiled). Compare apples-to-apples with [Bet 1: Minimal Statecharts + P Discipline](gamma-guide-bet1-statechart.md) and the 7-model study in [02-studies/execution-models.md](../02-studies/execution-models.md).

`γ` is a small language for the **5–15% of a system that coordinates state, concurrency, crashes, timeouts, and live upgrades**.

You keep your HTTP server, UI, SQL queries, logging library, and cloud SDKs in ordinary TypeScript or Rust. In Bet 2, you write straight-line `.gamma` flows using `await`, `par`, `race`, and `watching`. The compiler flattens your flow into the **exact same pure state machine (`step(state, event)`)** as Bet 1, emitting:
1. Plain TypeScript or Rust (a flat DFA `step()` function plus the same ~40-line runner — no VM, no big runtime).
2. An auto-generated deterministic fault simulator (crashes, torn writes, timeouts, cancels, live upgrades).
3. A formal TLA+ / Lean 4 model for unbounded safety and liveness checks.

---

## 1. The whole mental model in 30 seconds

Instead of splitting a workflow into separate `on State + Event` handlers, you write straight-line code that pauses at `await` (or `select`) points.

- Between any two `await` points, code runs **synchronously to completion** as one atomic reaction — zero OS threads, zero locks, zero preemptive races (the Esterel / Céu execution model).
- Every `local` DB write and checkpoint change in that reaction commits together in **one SQL transaction**.
- Every `emit` (log/metric) and `remote` call (Stripe, HTTP, timer) runs **after** commit.

Here is the exact same 12-line `Reminder` example from Bet 1, written in Bet 2:

```gamma
module Reminder
version 1

external Host {
  emit notify(user: String, msg: String)   // fire-and-forget (e.g. console.log or push)
}

flow Reminder(user: String, msg: String) uses Host {
  watching Signal::Cancel => return        // Cancel at any await aborts cleanly
  await @wait after(5s)                    // pauses durably; auto-cancelled if Cancel fires
  emit Host.notify(user, msg)
}
```

Under the hood, the compiler lowers `Reminder` into the exact same two states (`@wait`, `Done`) and pure `step()` function as Bet 1.

---

## 2. Four ideas in plain English (zero jargon)

Bet 2 shares the exact same four core rules as Bet 1:

1. **`@linear` ("must be handled once, never silently dropped"):**
   If a dynamic job or in-flight batch handle escapes a lexical `par`/`race` block, marking it `@linear` means **every path (success, error, timeout, cancel) must explicitly settle or cancel it once.** Inside `par`, `race`, and `watching`, fixed children are cleaned up automatically by lexical `finalize`.
2. **`sealed` ("only this file can create one"):**
   If module `Approval` defines `sealed type ApprovedToken`, **only functions inside `Approval` can create one**. No sibling module or host TS/Rust code can forge one to skip approval.
3. **`UncertainCrash` ("maybe the remote call happened before we died"):**
   If your server loses power after calling `stripe.payout()` and before committing the reply, the runner resumes with `UncertainCrash` so the compiler forces you to check (`bank_lookup`) before retrying.
4. **Pure immutable values ("no sneaky shared mutation"):**
   Ordinary records, lists, and maps are immutable values — zero `mut`, zero shared mutable references, zero `null`, no floats, deterministic sorted `Set`/`Map` iteration. Loops carry updated state explicitly (`loop (state = init) { ... continue (next) }`), eliminating concurrent-write races across `race` trails.

---

## 3. Keyword reference

### Core language (19 keywords)

| Keyword | Plain meaning |
| --- | --- |
| `module`, `version`, `use` | Names a file, its durable schema version (`version 2`), and imports. |
| `type` | Declares a data type: record (AND), tagged enum (OR), or narrow `where` type. |
| `sealed` | Marks a `type` constructible only inside its own module. |
| `external` | Declares the outside world (`emit`, `local`, `remote` operations). |
| `flow` | Declares a durable control-plane procedure lowered into a flat state machine. |
| `checkpoint` | Names a durable pause region and its versioned saved variables (`checkpoint Paying`). |
| `migrate` | Total function mapping every suspended `v1` checkpoint frame into a valid `v2` frame. |
| `await` | Pauses the current trail for a timer, signal, child, or `remote` call (must carry `@label` inside multi-await checkpoints). |
| `select` | Pauses until **whichever** listed event arrives first (Go-style event multiplexing). |
| `par` | Runs two or more trails concurrently until **all** finish (`par/and`). |
| `race` | Runs two or more trails concurrently; the first to finish **aborts** the rest (`par/or`). |
| `watching` | Aborts the enclosed block (unwinding all `finalize` cleanup) if the watched event fires. |
| `after` | Deterministic duration timer (`await after(24h)`), auto-cancelled if aborted. |
| `finalize` | Guaranteed unwind cleanup attached to a resource when its `race`/`watching` aborts. |
| `loop` / `continue` / `break` | Structured immutable state loop (`loop (x = 0) { ... continue (x + 1) }`); must pause or be bounded. |
| `return` | Terminates the `flow` with a result (running all active `finalize` handlers first). |
| `emit` / `local` / `issue` | Emits a fire-and-forget log (`emit`), same-DB SQL write (`local`), or non-blocking remote command (`issue`). |
| `let`, `if`, `match`, `for`, `fn`, `pub` | Local binding, branch, exhaustive match, deterministic loop (consumes `@linear` lists), pure helper, export. |

### Contract block (5 keywords — identical to Bet 1)

| Keyword | Plain meaning |
| --- | --- |
| `contract` | Small human-owned specification block checked against the lowered machine. |
| `invariant` | Safety rule holding in **every** reachable state (`always (...)`). |
| `liveness` | Progress rule checked under fairness (`A ~> B`). |
| `assumes` | Explicit environmental assumption about DB, clocks, or external APIs. |
| `scenario` | Concrete `given / when / expect` test guarding against misaligned specs. |

---

## 4. Types (identical to Bet 1)

```gamma
// Primitives: Bool, Int, Nat (>= 0), String, Bytes, Duration (500ms, 10s, 24h), Instant
// Deterministic collections: List<T>, Set<T>, Map<K, V>, Option<T>

type RequestId   = String   where self.len > 0
type Amount      = Int      where self > 0
type Timeout     = Duration where self > 0ms && self <= 60s
type Epoch       = Nat
type CheckResult = Pass | Fail(String)

// Sealed token — only Approval can mint one
module Approval {
  pub sealed type ApprovedToken { req: RequestId, approver: String, epoch: Epoch }
  pub fn verify(req: RequestId, approver: String, sig: Bytes, epoch: Epoch)
      -> Ok(ApprovedToken) | Err(String) { ... }
}
```

---

## 5. Integrating external side effects (`console.log`, DB writes, APIs)

Identical to Bet 1 — **all** outside interactions live in one `external` block with the exact same three physical categories:

| Category | Examples | Failure physics | How you call it in Bet 2 |
| --- | --- | --- | --- |
| **`emit`** | `console.log`, `pino`, metrics, traces | Fire-and-forget after commit. Never returns a value. | `emit Host.log(...)` — non-blocking, zero `timeout` or `UncertainCrash`. |
| **`local`** | `INSERT INTO invoices`, `UPDATE orders` in the **same** Postgres/SQLite DB | Atomic with the checkpoint commit at the end of the current reaction. | `local Host.mark_invoice_paying(...)` — non-blocking, zero `UncertainCrash`. |
| **`remote`** | Stripe API, LLM call, email, S3, separate DB/service | Runs *after* DB commit; reply resumes the flow. | `await @send Host.bank_payout(...)` — enforces `timeout` + `TimedOut` + `UncertainCrash` (unless `readonly`). |

```gamma
external Host {
  emit  log(event: String, req: RequestId)
  local mark_invoice_paying(req: RequestId, amount: Amount)
  local mark_invoice_paid(req: RequestId, receipt: ReceiptId)

  remote bank_payout(token: ApprovedToken, amount: Amount, key: String, timeout: Timeout)
    -> Ok(ReceiptId) | Retryable(String) | Fatal(String) | TimedOut | UncertainCrash

  remote readonly bank_lookup(key: String, timeout: Timeout)
    -> Found(ReceiptId) | NotFound | Retryable(String) | TimedOut
}
```

For `SELECT` (DB reads): either read in your HTTP handler and pass values as flow parameters (`PayoutFlow(req, amount, customer_tier)`), or declare a `remote readonly` query and `await` it so replay always sees the exact recorded answer.

---

## 6. How Bet 2 executes (and keeps `v1 → v2` safe)

1. **Deterministic flattening:** The compiler flattens nested `par`, `race`, `watching`, and `checkpoint` blocks into a finite deterministic automaton (`step(state, event)`) with run-to-completion reactions.
2. **Lexical cancellation:** When a `race` branch finishes or a `watching` event fires, every losing branch’s `finalize` handler runs deterministically (cancelling timers and draining child tasks) before the flow continues.
3. **Explicit checkpoint frames (avoiding silent `v1 → v2` breakage):** In naive `async` runtimes, editing a local variable or moving an `await` silently corrupts persisted `v1` stacks. In Bet 2, **every durable `await` or `select` must live inside a named `checkpoint`** (with explicit `@sublabel` tags if a checkpoint contains more than one pause). `gamma check` prints the exact lowered frame enum and rejects any incomplete `migrate v1 -> v2`.
4. **Crash recovery & derived `wake()`:** Identical to Bet 1 — crash before SQL commit rolls back cleanly; crash after a `remote` call resumes with `UncertainCrash`; unexpected adapter panics stay isolated per instance (`max_restarts`); `flow.wake()` is derived mechanically from active timers, remote calls, and `@linear` obligations.

---

## 7. Complete Example 1: Durable Payout Flow (with `v1 → v2` upgrade)

Notice how compact `Checking`, shared `Cancel`, and `Paying` become compared to Bet 1:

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
  uses Host, Signal<ApprovalEvent>
{
  emit Host.log("payout_started", req)

  // Watching Cancel covers BOTH Checking and WaitingApproval in one lexical scope.
  // If Cancel fires at any await inside, children and timers unwind via finalize.
  let token = watching Signal::Cancel => {
    emit Host.log("payout_cancelled", req)
    return Cancelled { req }
  } {
    // Stage 1: parallel checks + 30s timeout (first to finish aborts & drains the rest)
    let checks = checkpoint Checking {
      race {
        par {
          await child(BudgetCheck, req)     // built-in finalize: cancel & drain child
        } with {
          await child(ComplianceCheck, req) // built-in finalize: cancel & drain child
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
        loop () {
          match await @wait_sig Signal::Approve {
            (who, sig, epoch) =>
              match Approval::verify(req, who, sig, epoch) {
                Ok(tok) => break tok
                Err(_)  => { emit Host.log("approval_invalid", req); continue () }
              }
          }
        }
      } with {
        await after(24h) => return Rejected { req, reason: "approval_expired" }
      }
    }
  }

  // Outside `watching Cancel`: once Paying starts, Cancel is ignored cleanly.
  let key = "payout:" + req
  emit  Host.log("approval_accepted", req)
  local Host.mark_invoice_paying(req, amount) // commits atomically with entering Paying@send

  // Stage 3: non-recoverable payout with explicit sub-labels for v1 -> v2 migration
  checkpoint Paying(token, key) {
    loop () {
      match await @send Host.bank_payout(token, amount, key, timeout: 10s) {
        Ok(receipt) => {
          local Host.mark_invoice_paid(req, receipt) // commits atomically with returning Paid
          emit  Host.log("payout_paid", req)
          return Paid { req, receipt }
        }
        Fatal(why)   => return Rejected { req, reason: why }
        Retryable(_) => { await @backoff after(1s); continue () }
        TimedOut | UncertainCrash => {
          match await @lookup Host.bank_lookup(key, timeout: 10s) {
            Found(receipt) => {
              local Host.mark_invoice_paid(req, receipt)
              return Paid { req, receipt }
            }
            NotFound | Retryable(_) | TimedOut => { await @backoff after(1s); continue () }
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
  Paying@send(p)     => Paying@send    { ..p, key: "payout:" + p.req }
  Paying@lookup(p)   => Paying@lookup  { ..p, key: "payout:" + p.req }
  Paying@backoff(p)  => Paying@backoff { ..p, key: "payout:" + p.req }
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
    always (trace.count(Host.bank_payout.committed) <= 1)

  liveness eventual_settlement:
    always (at Paying ~> (returned Paid || returned Rejected))

  assumes A1_atomic_db:       "Host withTransaction commits checkpoint + local writes atomically."
  assumes A2_idempotent_bank: "Host.bank_payout deduplicates calls with identical keys."

  scenario cancel_mid_checks {
    given  Start("r1", 500)
    when   ChildDone(budget, Pass), Signal::Cancel
    expect ChildCancelled(compliance), returned Cancelled("r1"), trace.never(Host.bank_payout)
  }

  scenario crash_during_payout_reconciles {
    given  at Paying@send("r2", key = "payout:r2")
    when   InjectCrashAfterExternalBeforeCommit, Reopen
    expect returned Paid("r2"), trace.count(Host.bank_payout.committed) == 1
  }
}
```

---

## 8. Two real reactive protocols (comparing Bet 2 against Bet 1)

### A. Pi Durable `Writer` (pure immutable `loop` + Go-style `select`, zero `mut`)

```gamma
flow Writer() uses Storage, Inbox<@linear AdmittedPart> {
  // Loop parameters carry immutable state cleanly — zero shared mutable variables
  loop (
    in_flight: List<@linear AdmittedPart> = [],
    queued:    List<@linear AdmittedPart> = [],
    receipts:  Set<PartIdx> = {},
  ) {
    if in_flight.is_empty() {
      match queued {
        [] => {
          let part = await @idle Inbox.recv()
          continue ([], [part], {})
        }
        batch => {
          issue Storage.write_batch(payloads(batch))
          continue (batch, [], {})
        }
      }
    } else {
      // Wait for whichever event arrives next while the batch is in flight
      checkpoint Flushing(in_flight, queued, receipts) {
        select @wait {
          part    = Inbox.recv()            => continue (in_flight, queued.push(part), receipts)
          idx     = Storage.next_receipt()  => continue (in_flight, queued, receipts.insert(idx))
          outcome = Storage.batch_done()    => {
            // `for` consumes `in_flight` and discharges every @linear handle once
            for part in in_flight { settle_part(part, receipts, outcome) }
            continue ([], queued, {})
          }
        }
      }
    }
  }
}
```

### B. Brooker’s Distributed Fenced Lease Client

```gamma
external LeaseStore {
  remote cas(epoch: Epoch, holder: NodeId, timeout: Timeout)
    -> Ok(Epoch) | StaleEpoch(Epoch) | TimedOut | UncertainCrash | Fatal(String)
}

flow LeaseClient(holder: NodeId, init_epoch: Epoch, cas_timeout: Timeout, renew_interval: Duration)
  -> LeaseOutcome uses LeaseStore
{
  loop (epoch: Epoch = init_epoch) {
    checkpoint Renewing(epoch) {
      match await @cas LeaseStore.cas(epoch, holder, timeout: cas_timeout) {
        Ok(next)                  => { await @sleep after(renew_interval); continue (next) }
        StaleEpoch(seen)          => return Expired   { last_seen: seen }
        TimedOut | UncertainCrash => return Uncertain { suspect_epoch: epoch }
        Fatal(_)                  => return Expired   { last_seen: epoch }
      }
    }
  }
}
```

Notice the honest contrast with Bet 1:
- **`PayoutFlow`** and **`LeaseClient`** are noticeably shorter and read top-to-bottom like Go.
- **Pi Durable `Writer`** works cleanly with `loop` + `select` — and doing so reveals that an overlapping event multiplexer turns straight back into a manual state machine inside a `loop`.

---

## 9. Exact generated code & host integration (identical to Bet 1)

Bet 2 lowers into the **exact same** pure `step(state, event)` function and ~35-line TypeScript/Rust runner shown in [Bet 1 §9](gamma-guide-bet1-statechart.md#9-exact-generated-code--host-integration-typescript-and-rust). Your Postgres `withTransaction`, `console.log` (`execEmit`), SQL `INSERT`/`UPDATE` (`execLocal`), Stripe SDK (`bankPayout`), Express/Hono route, and Rust `PayoutFlowHost` trait are **100% identical** — the host cannot even tell whether the machine was authored in Bet 1 or Bet 2.

---

## 10. What `gamma` catches before code runs (and the 4 CLI commands)

- **`E0204` (`@linear` leak):** `Writer` loops back with an empty `in_flight` without settling every `@linear AdmittedPart`.
- **`E0318` (missing `UncertainCrash`):** `await @send Host.bank_payout` omits `UncertainCrash` or omits `timeout`.
- **`E0401` (incomplete upgrade):** `migrate v1 -> v2` omits `Paying@lookup`.
- **`E0412` (unlabeled durable pause):** a `checkpoint` with two `await`s omits `@sublabel` (making `v1 → v2` migration ambiguous).
- **`E0503` (forged `sealed` token):** `PayoutFlow` or host code tries to construct `ApprovedToken` directly.

Same four CLI commands: `gamma check`, `gamma build --target ts|rust`, `gamma test`, `gamma verify`.

---

## 11. Honest trade-offs of Bet 2

- **Where Bet 2 wins:** **Unbeatable ergonomics for linear workflows and simple loops.** `Reminder`, `PayoutFlow`, and `LeaseClient` read top-to-bottom like Go, and `watching` + `race` + `par` turn cancellation, timeouts, and child cleanup into lexical properties instead of state transitions.
- **Where Bet 2 costs more:**
  1. **Harder compiler & formal soundness proof:** Flattening nested `par`/`race`/`watching` blocks and proving that the lowered flat DFA refines the source semantics is substantially more compiler work than Bet 1.
  2. **Subtle `v1 → v2` upgrades on nested concurrency:** Changing the nesting of `par`/`race` blocks across versions changes the tree of active paused trails. *(Notably, clean versioned live migration of nested Esterel/Céu trail trees is also a genuinely novel, unsolved PL research problem if you want research depth.)*
  3. **Event multiplexers (`Writer`, `TaskScheduler`, Raft):** Overlapping events force `loop` + `select`, where Bet 1’s explicit state table is simpler and easier to audit.
