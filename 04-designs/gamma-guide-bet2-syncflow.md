# `γ` Guide — Bet 2: Synchronous Direct Flow (Céu / Esterel Style)

> **Status:** Design Candidate 2 (pre-implementation, illustrative syntax — not yet compiled). Compare apples-to-apples with [Bet 1: Minimal Statecharts + P Discipline](gamma-guide-bet1-statechart.md) and the 7-model study in [02-studies/execution-models.md](../02-studies/execution-models.md).

`γ` is a small language for the **5–15% of a system that coordinates state, concurrency, crashes, timeouts, and live upgrades**.

You keep your HTTP server, UI, SQL queries, logging library, and cloud SDKs in ordinary TypeScript or Rust. In Bet 2, you write straight-line `.gamma` flows using `await`, `par`, `race`, and `watching`. The compiler flattens your flow into the **exact same pure state machine (`init()` / `step(state, event)`)** as Bet 1, emitting:
1. Plain TypeScript or Rust (a flat DFA `step()` function plus the same ~50-line transactional-outbox runner — no VM, no big runtime).
2. An auto-generated deterministic fault simulator (crashes, torn writes, timeouts, cancels, live upgrades).
3. A formal TLA+ / Lean 4 model for unbounded safety and liveness checks.

---

## 1. The whole mental model in 30 seconds

Instead of splitting a workflow into separate `on State + Event` handlers, you write straight-line code that pauses at `await` (or `select`) points.

- Between any two `await` points, code runs **synchronously to completion** as one atomic reaction — zero OS threads, zero locks, zero preemptive races (the Esterel / Céu execution model).
- Every outbox intent and checkpoint change in that reaction commits together in **one atomic transaction** in `γ`’s own store.
- Every `emit` (log/metric) and `send` call (app DB, bank API, SSD storage, HTTP, timer) runs **after** commit.

Here is the exact same `Reminder` example from Bet 1, written in Bet 2:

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

1. **`linear type` ("must be handled once, never silently dropped"):**
   If a dynamic job or in-flight batch handle escapes a lexical `par`/`race` block, declaring its type `linear type AdmittedPart { ... }` (zero `@` annotations) means **every path (success, error, timeout, cancel) must explicitly settle or transfer it once**, and linearity propagates automatically to enclosing records and collections. Inside `par`, `race`, and `watching`, fixed children are cleaned up automatically by lexical `finalize`.
2. **`sealed` ("only this file can create one"):**
   If module `Approval` defines `sealed type ApprovedToken`, **only functions inside `Approval` can create one**. No sibling module or host TS/Rust code can forge one to skip approval.
3. **`UncertainCrash` ("maybe the external call happened before we died"):**
   If your server loses power after calling `bank.payout()` and before committing the reply, the runner resumes with `UncertainCrash` so the compiler forces you to check (`bank_lookup`) before retrying.
4. **Pure immutable values ("no sneaky shared mutation"):**
   Ordinary records, lists, and maps are immutable values — zero `mut`, zero shared mutable references, zero `null`, no floats, deterministic sorted `Set`/`Map` iteration. Loops carry updated state explicitly (`loop (state = init) { ... continue (next) }`), eliminating concurrent-write races across `race` trails.

---

## 3. Five syntax rules (identical to Bet 1 — zero shortcuts)

Bet 2 follows the exact same uniform data and expression grammar as Bet 1:

1. **Records (AND types) are always named `type Name { ... }`:** Constructed only with explicit fields (`PaidData { req: req, receipt: receipt }`). Updated (same type only) via **`expr with { field: value }`**. No `..` spread syntax and no inline `{ ... }` inside enums or checkpoints.
2. **Variants (OR types — enums, signals, outcomes) have only two forms:** unit (`Pass`, `Cancel`) or single payload (`Paid(PaidData)`, `Fail(String)`). Always constructed and matched as `Tag` or `Tag(x)`.
3. **External & obligation actions use four bare keywords:** `emit` (one-way fire-and-forget), `send` (two-way async outbox command returning `AttemptId`; optional `readonly`; all parameters declared explicitly in `external`), `cancel` (retires an obsolete `AttemptId`), and `settle` (discharges a `linear` handle inside a reply declaring `settles(Type)`).
4. **Durable pauses live inside named `checkpoint`s:** Every durable `await`/`select` carries an explicit `@label` inside multi-pause checkpoints so `migrate v1 -> v2` maps named records explicitly (zero `..` spread).
5. **Parentheses `(...)` have one job:** calls and variant payloads (`fn(a, b)`, `Tag(x)`), plus arithmetic grouping. Keywords (`if`, `match`, `for`, `await`, `return`, `emit`, `send`, `cancel`, `settle`) never wrap their operand in parentheses.

---

## 4. Keyword reference

### Control-plane keywords (specific to `γ`)

| Keyword | Plain meaning |
| --- | --- |
| `module`, `version`, `use` | Names a file, its durable schema version (`version 2`), and imports. |
| `type`, `linear`, `sealed` | Declares a record (AND), tagged enum (OR), or narrow `where` type; `linear` forbids copying or silently dropping values of the type; `sealed` restricts construction to this module. |
| `external`, `emit`, `send`, `readonly`, `cancel` | Declares and invokes external operations: one-way `emit`, two-way outbox `send` (returning `AttemptId`; `readonly` for safe retries; all parameters declared explicitly), and `cancel <attempt_id>`. |
| `settles`, `settle` | `settles(LinearType)` on an `external` reply authorizes `settle <expr>` to discharge a matching `linear` handle. |
| `flow`, `uses`, `now` | Declares a durable control-plane procedure, its external interfaces, and reads the deterministic runner-injected timestamp (`now: Instant`). |
| `checkpoint`, `defer` | Names a durable pause region, its saved variables, and any early signals buffered (`defer`) for later stages. |
| `migrate` | Total function mapping every suspended `v1` checkpoint frame into a valid `v2` frame. |
| `await`, `select` | Pauses for one timer/signal/child/`send` reply (`await`, with `@label`), or whichever listed event arrives first (`select`). |
| `par`, `race`, `watching` | Scoped concurrency: wait for all (`par`), first wins & aborts rest (`race`), or abort block on event (`watching`). |
| `after`, `finalize` | Deterministic duration timer (`after(24h)`) and guaranteed unwind cleanup when aborted. |
| `loop`, `continue`, `break`, `return` | Structured immutable state loop (must pause or be bounded), loop exit, and flow termination (unwinding `finalize`). |

### Standard expression keywords (familiar from Rust / TypeScript)

| Keyword | Plain meaning |
| --- | --- |
| `let`, `if`, `else`, `match`, `for`, `fn`, `pub`, `where`, `with` | Local binding, branch, exhaustive match, deterministic loop (consumes `List`s of `linear` items), pure helper, export, refinement predicate, record update (`r with { f: v }`). |

### Contract block (human-owned — identical to Bet 1)

| Keyword | Plain meaning |
| --- | --- |
| `contract` | Small human-owned specification block checked against the lowered machine. |
| `invariant` | Safety rule holding in **every** reachable state (`always (...)`). |
| `liveness` | Progress rule checked under fairness (`A ~> B`). |
| `assumes` | Explicit environmental assumption about DB, clocks, or external APIs. |
| `scenario` | Concrete `given / when / expect` test guarding against misaligned specs. |

---

## 5. Types & TypeScript ↔ Rust mapping (identical to Bet 1)

```gamma
// Narrow types (refinements)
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

### Exact type spec & TypeScript ↔ Rust middle ground (zero-wrapper boundary)

| `γ` type | Exact spec | TypeScript emitted | Rust emitted | Conversion cost |
| --- | --- | --- | --- | --- |
| `Bool` | boolean | `boolean` | `bool` | Zero |
| `Int` / `Nat` | **53-bit safe integer** (`±(2^53−1)`) | `number` (no `BigInt`) | `i64` / `u64` (bounds-checked) | Zero |
| `Instant` / `Duration` | unsigned ms (`Nat`, ~285k years) | `number` | `u64` | Zero |
| `String` / `Bytes` | UTF-8 / raw bytes | `string` / `Uint8Array` | `String` / `Vec<u8>` | Zero |
| Record (**AND** type) | named fields (`type R { ... }`) | `{ readonly a: T; ... }` | `struct R { ... }` | Zero |
| Enum (**OR** type) | unit or single-payload (`Tag` / `Tag(T)`) | `{ tag: "Pass" } \| { tag: "Fail", value: string }` | `enum E { Pass, Fail(String) }` | Zero |
| `Option<T>` | built-in OR type (`None \| Some(T)`, zero `null`) | `{ readonly tag: "None" } \| { readonly tag: "Some"; readonly value: T }` | `Option<T>` | Zero (lossless JSON & nesting) |
| `List<T>` | ordered array | `readonly T[]` | `Vec<T>` | Zero |
| `Map<K, V>` / `Set<T>` | deterministic sorted order (`K` / `T` non-linear) | sorted entries helper | `BTreeMap` / `BTreeSet` | Tiny (control-plane maps hold ~2–50 items) |
| `linear type` | must be consumed/transferred once (propagates to containers) | plain TS record/enum (checked statically) | non-`Copy` `struct`/`enum` | Zero (erased at runtime) |
| `sealed type` | opaque capability token | branded TS type (`unique symbol`) | `struct` with private fields | Zero (erased at runtime) |

Control-plane time is plain integer milliseconds (`now: Instant` is injected deterministically by the runner — calendar/timezone math stays in host TS/Rust). Complex parsing, crypto, or regexes stay in pure host FFI functions. Built-in parameterized types only (`Option<T>`, `List<T>`, `Map<K, V>`, `Set<T>`) — no user-defined generics and no `null`.

---

## 6. Integrating external side effects (`console.log`, DB writes, APIs)

Identical to Bet 1 — **`γ` never assumes it shares a database or transaction with your app**. All outside interactions live in one `external` block with **two** honest physical categories (plus pure host FFI):

| Category | Examples | Failure physics | How you call it in Bet 2 |
| --- | --- | --- | --- |
| **`emit`** | `console.log`, `pino`, metrics, traces | Fire-and-forget after commit. Never returns a value. | `emit Host.log(...)` — non-blocking, zero `timeout` or `UncertainCrash`. |
| **`send`** | **Your app’s own DB (`OrdersDB`)**, SSD storage, microservices, bank API, LLM, email, S3 | Separate failure domain; runs *after* commit via durable outbox; reply resumes the flow. | `await @send Host.bank_payout(...)` (blocking trail) or `let id = send Storage.write_batch(...)` (non-blocking) — enforces `timeout` + `TimedOut` + `UncertainCrash` (unless `readonly`). |

```gamma
external Host {
  emit log(event: String, req: RequestId)

  send bank_payout(token: ApprovedToken, amount: Amount, key: String, timeout: Timeout, safe_until: Instant)
    -> Ok(ReceiptId) | Retryable(String) | Fatal(String) | TimedOut | Expired | UncertainCrash

  send readonly bank_lookup(key: String, timeout: Timeout)
    -> Found(ReceiptId) | NotFound | Retryable(String) | TimedOut
}
```

For writing or reading your application’s own DB: use idempotent `send` commands for writes (or project `γ`’s committed state directly), and either pass `SELECT` results as flow arguments or declare a `send readonly` query so replay always sees the exact recorded answer. *(Tradeoff: keeping `γ`’s store separate cleanly avoids assuming a shared DB connection, at the real architectural cost that workflows needing atomic updates to both workflow state and business tables in one DB transaction must use either a shared-store projection or idempotent `send` + reconciliation.)*

---

## 7. How Bet 2 executes (and keeps `v1 → v2` safe)

1. **Deterministic flattening:** The compiler flattens nested `par`, `race`, `watching`, and `checkpoint` blocks into the exact same flat automaton (`init()` / `step(state, event)`) and transactional-outbox runner as Bet 1.
2. **Lexical cancellation lowers to durable `Draining`:** When a `race` branch finishes, a `par` branch returns early on fail-fast, or `watching Signal::Cancel` fires while child tasks are still live, the lowered machine **does not** persist terminal `Cancelled` / `Rejected` yet. It persists a durable **`Draining`** frame (emitting cancel intents into the durable outbox) and enters the terminal state only once every child’s `finalize` drain ack commits.
3. **Explicit checkpoint frames & upgrade envelope (`v1 → v2`):** Every durable `await` or `select` must live inside a named `checkpoint` (with explicit `@sublabel` tags if a checkpoint contains multiple pauses). Alongside the user’s `migrate v1 -> v2`, the durable envelope preserves **partial child results, original absolute `deadline_at` timestamps (never reset on upgrade), deferred inbox events, and active outbox `AttemptId`s**.
4. **Full outbox attempt lifecycle, `claimGen` fencing, `safe_until` & derived `wake()`:** Identical to [Bet 1 §7](gamma-guide-bet1-statechart.md#7-how-bet-1-executes-and-survives-crashes) — `create()` persists initial state + timers + outbox through the same path as `dispatch()`; one atomic transaction consumes `eventId`, retires `(AttemptId, claimGen)` (fencing out late replies from reclaimed `readonly` workers), saves/replays `deferred_inbox` on state change, and commits checkpoint + timers + new intents; `pumpOutbox()` checks a fresh `now >= safe_until` right before dispatch (forwarding `expires_at` to the provider); and `wake()` returns `RunnableNow | DueAt(Instant) | Blocked`.

---

## 8. Complete Example 1: Durable Payout Flow (trace-matched with Bet 1)

This version produces the **exact same observable traces** as Bet 1 — including fail-fast cancellation when `Budget` fails while `Compliance` hangs, durable `Draining` before terminal state, explicit `defer Signal::Approve` buffering during `Checking`, bounded retries (`attempts <= 5`) into `NeedsReconciliation`, and explicit zero-spread `v1 → v2` migration:

```gamma
module PayoutFlow
version 2

use Approval::{ApprovedToken}

type ApproveInput  { who: String, sig: Bytes, epoch: Epoch }
type PaidData      { req: RequestId, receipt: ReceiptId }
type RejectedData  { req: RequestId, reason: String }
type CancelData    { req: RequestId }
type ReconcileData { req: RequestId, key: String }

type Outcome =
  | Paid(PaidData)
  | Rejected(RejectedData)
  | Cancelled(CancelData)
  | NeedsReconciliation(ReconcileData)

// ------------------------------------------------------------------
// 1. Straight-line flow with lexical cancellation & named checkpoints
// ------------------------------------------------------------------
flow PayoutFlow(req: RequestId, amount: Amount) -> Outcome
  uses Host, Signal<ApprovalEvent>
{
  emit Host.log("payout_started", req)

  // Watching Cancel covers BOTH Checking and WaitingApproval.
  // If Cancel fires while children are live in Checking, `finalize` lowers to durable Draining
  // before persisting Cancelled.
  let token = watching Signal::Cancel => {
    emit Host.log("payout_cancelled", req)
    return Cancelled(CancelData { req: req })
  } {
    // Stage 1: parallel checks + 30s timeout + explicit early-approval deferral (matches Bet 1!)
    // Either branch returning Rejected immediately aborts & durably drains the hanging sibling.
    checkpoint Checking defer Signal::Approve {
      race {
        par {
          match await @budget child(BudgetCheck, req) {
            Pass      => {}
            Fail(why) => return Rejected(RejectedData { req: req, reason: why })
          }
        } with {
          match await @compliance child(ComplianceCheck, req) {
            Pass      => {}
            Fail(why) => return Rejected(RejectedData { req: req, reason: why })
          }
        }
      } with {
        await @checks_timeout after(30s)
        return Rejected(RejectedData { req: req, reason: "checks_timed_out" })
      }
    }

    // Stage 2: wait up to 24h for a valid approval (replays any Signal::Approve deferred in Checking)
    let notes: Option<String> = None
    checkpoint WaitingApproval(notes) {
      race {
        loop () {
          let a = await @wait_sig Signal::Approve
          match Approval::verify(req, a.who, a.sig, a.epoch) {
            Ok(tok) => break tok
            Err(_)  => { emit Host.log("approval_invalid", req); continue () }
          }
        }
      } with {
        await after(24h) => return Rejected(RejectedData { req: req, reason: "approval_expired" })
      }
    }
  }

  // Outside `watching Cancel`: once Paying starts, Cancel is ignored cleanly.
  let key        = "payout:" + req
  let safe_until = now + 6d                                           // built-in deterministic `now`; strictly inside bank's 7d window (A2)
  emit Host.log("approval_accepted", req)

  // Stage 3: bounded non-recoverable payout (<= 5 attempts AND before safe_until)
  checkpoint Paying(token, key, safe_until) {
    loop (attempts: Nat = 1) {
      match await @send Host.bank_payout(token, amount, key, timeout: 10s, safe_until: safe_until) {
        Ok(receipt) => {
          emit Host.log("payout_paid", req)
          return Paid(PaidData { req: req, receipt: receipt })
        }
        Fatal(why) => return Rejected(RejectedData { req: req, reason: why })
        Expired    => return NeedsReconciliation(ReconcileData { req: req, key: key })
        Retryable(_) => {
          if attempts >= 5 { return NeedsReconciliation(ReconcileData { req: req, key: key }) }
          await @backoff after(1s)
          if now >= safe_until { return NeedsReconciliation(ReconcileData { req: req, key: key }) }
          continue (attempts + 1)
        }
        TimedOut | UncertainCrash => {
          match await @lookup Host.bank_lookup(key, timeout: 10s) {
            Found(receipt) => {
              emit Host.log("payout_paid", req)
              return Paid(PaidData { req: req, receipt: receipt })
            }
            NotFound | Retryable(_) | TimedOut => {
              if attempts >= 5 { return NeedsReconciliation(ReconcileData { req: req, key: key }) }
              await @backoff after(1s)
              if now >= safe_until { return NeedsReconciliation(ReconcileData { req: req, key: key }) }
              continue (attempts + 1)
            }
          }
        }
      }
    }
  }
}

// ------------------------------------------------------------------
// 2. Total v1 -> v2 migration over compiler-checked checkpoint frames (zero `..` spread!)
// ------------------------------------------------------------------
fn upgrade_paying_frame(p: v1::PayingFrame) -> v2::PayingFrame {
  v2::PayingFrame {
    req:        p.req,
    amount:     p.amount,
    token:      p.token,
    key:        "payout:" + p.req,
    attempts:   p.attempts,
    safe_until: p.safe_until,
  }
}

migrate v1 -> v2 {
  Checking(c)          => Checking(c)                                 // envelope preserves partial results & original 30s deadline
  Checking@draining(d) => Checking@draining(d)                        // lowered durable Draining frame
  WaitingApproval(w)   => WaitingApproval(v2::ApprovalFrame { req: w.req, amount: w.amount, notes: None })
  Paying@send(p)       => Paying@send(upgrade_paying_frame(p))
  Paying@lookup(p)     => Paying@lookup(upgrade_paying_frame(p))
  Paying@backoff(p)    => Paying@backoff(upgrade_paying_frame(p))
}

// ------------------------------------------------------------------
// 3. Human-owned contract (identical semantics & scenarios to Bet 1)
// ------------------------------------------------------------------
contract {
  // ApprovedToken is `sealed` to Approval, so every bank_payout call proves valid approval for this req
  invariant payout_matches_approved_request:
    always (at Paying ==> frame.token.req == req)

  invariant no_terminal_with_live_children:
    always (is_terminal() ==> live_children() == 0)

  invariant at_most_once_payout:
    always (trace.count(Host.bank_payout.committed) <= 1)

  liveness eventual_settlement:
    always (at Paying ~> (returned Paid || returned Rejected || returned NeedsReconciliation))

  assumes A1_atomic_db:             "Host withTransaction commits γ checkpoint + timers + deferred inbox + outbox atomically."
  assumes A2_bank_key_window:       "Benchmark bank deduplicates `key` and serves `bank_lookup(key)` for >= 7 days."
  assumes A3_timer_progress:        "Host timers and external call timeouts eventually fire."
  assumes A4_bounded_dispatch_delay:"Bank enforces a server-issued deadline (`expires_at <= safe_until`), OR host clock skew + worker pause + transit stays < 24h (buffer between 6d safe_until and 7d retention)."

  scenario cancel_mid_checks_drains_first {
    given  Init("r1", 500)
    when   ChildDone(budget, Pass), Signal::Cancel
    expect at Checking@draining("r1"), ChildCancelIssued(compliance)
    when   ChildSettled(compliance, Cancelled)
    expect returned Cancelled("r1"), live_children() == 0, trace.never(Host.bank_payout)
  }

  scenario upgrade_mid_checks_crash_and_dup_reply {
    given  v1::Checking("r2", 500), ChildDone(budget, Pass)
    when   Upgrade(v1 -> v2), InjectCrash, Reopen,
           ChildDone(compliance, Pass, dup = 2, near_original_deadline = true)
    expect at WaitingApproval("r2"), original_deadline_preserved, duplicate_reply_ignored
  }

  scenario crash_during_payout_reconciles {
    given  at Paying@send("r3", key = "payout:r3")
    when   InjectCrashAfterExternalBeforeCommit, Reopen
    expect returned Paid("r3"), trace.count(Host.bank_payout.committed) == 1
  }
}
```

---

## 9. Two real reactive protocols (comparing Bet 2 against Bet 1)

### A. Pi Durable `Writer` (pure immutable `loop` + `select` + `AttemptId` correlation)

```gamma
module Writer
version 1

linear type AdmittedPart { idx: PartIdx, payload: Bytes }

type BatchDone    { batch_id: AttemptId, outcome: CommitOutcome }
type ReceiptEvent { batch_id: AttemptId, idx: PartIdx }

external Host {
  emit resolve_part(id: PartIdx, outcome: CommitOutcome)
  emit resolve_uncertain(id: PartIdx, confirmed: Bool)
}

external Storage {
  send write_batch(payloads: List<Bytes>, timeout: Timeout)
    -> settles(AdmittedPart) Done(BatchDone)
     | settles(AdmittedPart) TimedOut(AttemptId)
     | settles(AdmittedPart) UncertainCrash(AttemptId)
}

flow Writer() uses Host, Storage, Inbox<AdmittedPart>, Signal<ReceiptEvent> {
  // Loop parameters carry immutable state + active batch_id — zero shared mutable variables
  loop (
    batch_id:  Option<AttemptId> = None,
    in_flight: List<AdmittedPart> = [],
    queued:    List<AdmittedPart> = [],
    receipts:  Set<PartIdx> = {},
  ) {
    match batch_id {
      None =>
        match queued {
          [] => {
            let part = await @idle Inbox.recv()
            continue (None, [], [part], {})
          }
          batch => {
            let id = send Storage.write_batch(payloads(batch), timeout: 10s)
            continue (Some(id), batch, [], {})
          }
        }
      Some(active_id) =>
        checkpoint Flushing(active_id, in_flight, queued, receipts) {
          select @wait {
            part = Inbox.recv() =>
              continue (Some(active_id), in_flight, queued.push(part), receipts)
            r = Signal::StorageReceipt =>
              if r.batch_id == active_id { continue (Some(active_id), in_flight, queued, receipts.insert(r.idx)) }
              else                       { continue (Some(active_id), in_flight, queued, receipts) }
            Storage.write_batch::Done(d) =>
              if d.batch_id != active_id {
                continue (Some(active_id), in_flight, queued, receipts)
              } else {
                for part in in_flight { emit Host.resolve_part(part.idx, d.outcome); settle part }
                continue (None, [], queued, {})
              }
            Storage.write_batch::TimedOut(id) | Storage.write_batch::UncertainCrash(id) =>
              if id != active_id {
                continue (Some(active_id), in_flight, queued, receipts)
              } else {
                // Parts already confirmed in `receipts` resolve as stored; only unreceipted parts fail as uncertain
                for part in in_flight { emit Host.resolve_uncertain(part.idx, receipts.contains(part.idx)); settle part }
                continue (None, [], queued, {})
              }
          }
        }
    }
  }
}
```

### B. Brooker’s Distributed Fenced Lease Client

```gamma
module LeaseClient
version 1

external LeaseStore {
  send cas(epoch: Epoch, holder: NodeId, timeout: Timeout)
    -> Ok(Epoch) | StaleEpoch(Epoch) | TimedOut | UncertainCrash | Fatal(String)
}

type LeaseOutcome = Expired(Epoch) | Uncertain(Epoch)

flow LeaseClient(holder: NodeId, init_epoch: Epoch, cas_timeout: Timeout, renew_interval: Duration)
  -> LeaseOutcome uses LeaseStore
{
  loop (epoch: Epoch = init_epoch) {
    checkpoint Renewing(epoch) {
      match await @cas LeaseStore.cas(epoch, holder, timeout: cas_timeout) {
        Ok(next)                  => { await @sleep after(renew_interval); continue (next) }
        StaleEpoch(seen)          => return Expired(seen)
        TimedOut | UncertainCrash => return Uncertain(epoch)
        Fatal(_)                  => return Expired(epoch)
      }
    }
  }
}
```

Notice the honest contrast with Bet 1:
- **`PayoutFlow`** and **`LeaseClient`** are noticeably shorter and read top-to-bottom like Go.
- **Pi Durable `Writer`** works cleanly with `loop` + `select` — and doing so reveals that an overlapping event multiplexer turns straight back into a manual state machine inside a `loop`.

---

## 10. Exact generated code & host integration (identical to Bet 1)

Bet 2 lowers into the **exact same** pure `init()` / `step(state, event)` functions and decoupled transactional-outbox runner contract shown in [Bet 1 §10](gamma-guide-bet1-statechart.md#10-host-integration-typescript-and-rust). Your drop-in store adapter, `console.log` (`execEmit`), benchmark `bankClient` (`execSend`), Express/Hono routes, and Rust `PayoutFlowEffects` trait are **100% identical** — the host cannot even tell whether the machine was authored in Bet 1 or Bet 2.

---

## 11. What `gamma` catches before code runs (and the 4 CLI commands)

- **`E0204` (`linear` leak):** `Writer` loops back with an empty `in_flight` without settling every `AdmittedPart`.
- **`E0318` (missing `UncertainCrash`):** `await @send Host.bank_payout` omits `UncertainCrash` or omits `timeout`.
- **`E0401` (incomplete upgrade):** `migrate v1 -> v2` omits `Paying@lookup`.
- **`E0412` (unlabeled durable pause):** a `checkpoint` with two `await`s omits `@sublabel` (making `v1 → v2` migration ambiguous).
- **`E0503` (forged `sealed` token):** `PayoutFlow` or host code tries to construct `ApprovedToken` directly.

Same four CLI commands and speed NFRs: `gamma check` (< 100 ms), `gamma build --target ts|rust` (< 200 ms), `gamma test` (< 5 s local), `gamma verify` (PR/CI).

---

## 12. Honest trade-offs of Bet 2

- **Where Bet 2 wins:** **Unbeatable ergonomics for linear workflows and simple loops.** `Reminder`, `PayoutFlow`, and `LeaseClient` read top-to-bottom like Go, and `watching` + `race` + `par` turn cancellation, timeouts, and child cleanup into lexical properties instead of state transitions.
- **Where Bet 2 costs more:**
  1. **Harder compiler & formal soundness proof:** Flattening nested `par`/`race`/`watching` blocks and proving that the lowered flat DFA refines the source semantics is substantially more compiler work than Bet 1.
  2. **Subtle `v1 → v2` upgrades on nested concurrency:** Changing the nesting of `par`/`race` blocks across versions changes the tree of active paused trails. *(Notably, clean versioned live migration of nested Esterel/Céu trail trees is also a genuinely novel, unsolved PL research problem if you want research depth.)*
  3. **Event multiplexers (`Writer`, `TaskScheduler`, Raft):** Overlapping events force `loop` + `select`, where Bet 1’s explicit state table is simpler and easier to audit.
