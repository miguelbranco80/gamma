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
- Every `emit` (log/metric) and `remote` call (app DB, bank API, HTTP, timer) runs **after** commit.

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

1. **`@linear` ("must be handled once, never silently dropped"):**
   If a dynamic job or in-flight batch handle escapes a lexical `par`/`race` block, marking it `@linear` means **every path (success, error, timeout, cancel) must explicitly settle or cancel it once.** Inside `par`, `race`, and `watching`, fixed children are cleaned up automatically by lexical `finalize`.
2. **`sealed` ("only this file can create one"):**
   If module `Approval` defines `sealed type ApprovedToken`, **only functions inside `Approval` can create one**. No sibling module or host TS/Rust code can forge one to skip approval.
3. **`UncertainCrash` ("maybe the remote call happened before we died"):**
   If your server loses power after calling `bank.payout()` and before committing the reply, the runner resumes with `UncertainCrash` so the compiler forces you to check (`bank_lookup`) before retrying.
4. **Pure immutable values ("no sneaky shared mutation"):**
   Ordinary records, lists, and maps are immutable values — zero `mut`, zero shared mutable references, zero `null`, no floats, deterministic sorted `Set`/`Map` iteration. Loops carry updated state explicitly (`loop (state = init) { ... continue (next) }`), eliminating concurrent-write races across `race` trails.

---

## 3. Keyword reference

### Control-plane keywords (specific to `γ`)

| Keyword | Plain meaning |
| --- | --- |
| `module`, `version`, `use` | Names a file, its durable schema version (`version 2`), and imports. |
| `type`, `sealed` | Declares a data type (record, enum, or `where` refinement); `sealed` restricts construction to this module. |
| `external` (`emit`, `remote`, `readonly`) | Declares external operations by failure physics (fire-and-forget observability or async remote I/O). |
| `flow`, `uses` | Declares a durable control-plane procedure (and its external interfaces), lowered into a flat state machine. |
| `checkpoint`, `defer` | Names a durable pause region, its saved variables, and any early signals buffered (`defer`) for later stages. |
| `migrate` | Total function mapping every suspended `v1` checkpoint frame into a valid `v2` frame. |
| `await`, `select` | Pauses for one timer/signal/child/`remote` call (`await`, with `@label`), or whichever listed event arrives first (`select`). |
| `par`, `race`, `watching` | Scoped concurrency: wait for all (`par`), first wins & aborts rest (`race`), or abort block on event (`watching`). |
| `after`, `finalize` | Deterministic duration timer (`after(24h)`) and guaranteed unwind cleanup when aborted. |
| `loop`, `continue`, `break`, `return` | Structured immutable state loop (must pause or be bounded), loop exit, and flow termination (unwinding `finalize`). |
| `emit`, `issue` | Emits a fire-and-forget log/metric (`emit`) or non-blocking outbox command (`issue`, returning `AttemptId`). |

### Standard expression keywords (familiar from Rust / TypeScript)

| Keyword | Plain meaning |
| --- | --- |
| `let`, `if`, `else`, `match`, `for`, `fn`, `pub`, `where` | Local binding, branch, exhaustive match, deterministic loop (consumes `@linear` lists), pure helper, export, refinement predicate. |

### Contract block (human-owned — identical to Bet 1)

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
// Primitives: Bool, Int, Nat (>= 0), String, Bytes, Duration (500ms, 10s, 24h), Instant, AttemptId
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

**Exact type spec & TypeScript ↔ Rust middle ground (zero-wrapper boundary):**

| `γ` type | Exact spec | TypeScript emitted | Rust emitted | Conversion cost |
| --- | --- | --- | --- | --- |
| `Bool` | boolean | `boolean` | `bool` | Zero |
| `Int` / `Nat` | **53-bit safe integer** (`±(2^53−1)`) | `number` (no `BigInt`) | `i64` / `u64` (bounds-checked) | Zero |
| `Instant` / `Duration` | unsigned ms (`Nat`, ~285k years) | `number` | `u64` | Zero |
| `String` / `Bytes` | UTF-8 / raw bytes | `string` / `Uint8Array` | `String` / `Vec<u8>` | Zero |
| Record (**AND** type) | named fields | `{ readonly a: T; ... }` | `struct` | Zero |
| Enum (**OR** type) | tagged variants (exhaustive `match`) | `{ tag: "Pass" } \| { tag: "Fail", value: string }` | `enum` | Zero |
| `Option<T>` | present or absent | `T \| undefined` | `Option<T>` | Zero |
| `List<T>` | ordered array | `readonly T[]` | `Vec<T>` | Zero |
| `Map<K, V>` / `Set<T>` | deterministic sorted order | sorted entries helper | `BTreeMap` / `BTreeSet` | Tiny (control-plane maps hold ~2–50 items) |
| `sealed type` | opaque capability token | branded TS type (`unique symbol`) | `struct` with private fields | Zero (erased at runtime) |

Control-plane time is plain integer milliseconds (calendar/timezone math stays in host TS/Rust). Complex parsing, crypto, or regexes stay in pure host FFI functions.

---

## 5. Integrating external side effects (`console.log`, DB writes, APIs)

Identical to Bet 1 — **`γ` never assumes it shares a database or transaction with your app**. All outside interactions live in one `external` block with **two** honest physical categories (plus pure host FFI):

| Category | Examples | Failure physics | How you call it in Bet 2 |
| --- | --- | --- | --- |
| **`emit`** | `console.log`, `pino`, metrics, traces | Fire-and-forget after commit. Never returns a value. | `emit Host.log(...)` — non-blocking, zero `timeout` or `UncertainCrash`. |
| **`remote`** | **Your app’s own DB (`OrdersDB`)**, microservices, bank API, LLM, email, S3 | Separate failure domain; runs *after* commit via durable outbox; reply resumes the flow. | `await @send Host.bank_payout(...)` — enforces `timeout` + `TimedOut` + `UncertainCrash` (unless `readonly`). |

```gamma
external Host {
  emit log(event: String, req: RequestId)

  remote bank_payout(token: ApprovedToken, amount: Amount, key: String, timeout: Timeout)
    -> Ok(ReceiptId) | Retryable(String) | Fatal(String) | TimedOut | UncertainCrash

  remote readonly bank_lookup(key: String, timeout: Timeout)
    -> Found(ReceiptId) | NotFound | Retryable(String) | TimedOut
}
```

For writing or reading your application’s own DB: use idempotent `remote` commands for writes (or project `γ`’s committed state directly), and either pass `SELECT` results as flow arguments or declare a `remote readonly` query so replay always sees the exact recorded answer.

---

## 6. How Bet 2 executes (and keeps `v1 → v2` safe)

1. **Deterministic flattening:** The compiler flattens nested `par`, `race`, `watching`, and `checkpoint` blocks into the exact same flat automaton (`step(state, event)`) and transactional-outbox runner as Bet 1.
2. **Lexical cancellation lowers to durable `Draining`:** When a `race` branch finishes, a `par` branch returns early on fail-fast, or `watching Signal::Cancel` fires while child tasks are still live, the lowered machine **does not** persist terminal `Cancelled` / `Rejected` yet. It persists a durable **`Draining`** frame (emitting cancel intents into the durable outbox) and enters the terminal state only once every child’s `finalize` drain ack commits.
3. **Explicit checkpoint frames & upgrade envelope (`v1 → v2`):** Every durable `await` or `select` must live inside a named `checkpoint` (with explicit `@sublabel` tags if a checkpoint contains multiple pauses). Alongside the user’s `migrate v1 -> v2`, the durable envelope preserves **partial child results, original absolute `deadline_at` timestamps (never reset on upgrade), deferred inbox events, and active outbox `attempt_id`s**.
4. **Transactional outbox, `attempt_id` correlation & derived `wake()`:** Identical to [Bet 1 §6](gamma-guide-bet1-statechart.md#6-how-bet-1-executes-and-survives-crashes) — outbox intents and `attempt_id`s commit atomically with the checkpoint frame, stale/duplicate replies are discarded by `attempt_id`, crashes after dispatching a non-`readonly` remote call resume with `UncertainCrash`, and `wake()` returns `RunnableNow | DueAt(Instant) | Blocked`.

---

## 7. Complete Example 1: Durable Payout Flow (trace-matched with Bet 1)

This version produces the **exact same observable traces** as Bet 1 — including fail-fast cancellation when `Budget` fails while `Compliance` hangs, durable `Draining` before terminal state, explicit `defer Signal::Approve` buffering during `Checking`, bounded retries (`attempts <= 5`) into `NeedsReconciliation`, and the exact same `v1 → v2` upgrade contract:

```gamma
module PayoutFlow
version 2

use Approval::{ApprovedToken}

type Outcome =
  | Paid                { req: RequestId, receipt: ReceiptId }
  | Rejected            { req: RequestId, reason: String }
  | Cancelled           { req: RequestId }
  | NeedsReconciliation { req: RequestId, key: String }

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
    return Cancelled { req }
  } {
    // Stage 1: parallel checks + 30s timeout + explicit early-approval deferral (matches Bet 1!)
    // Either branch returning Rejected immediately aborts & durably drains the hanging sibling.
    checkpoint Checking defer Signal::Approve {
      race {
        par {
          match await @budget child(BudgetCheck, req) {
            Pass      => {}
            Fail(why) => return Rejected { req, reason: why } // fail-fast -> durable Draining of compliance
          }
        } with {
          match await @compliance child(ComplianceCheck, req) {
            Pass      => {}
            Fail(why) => return Rejected { req, reason: why } // fail-fast -> durable Draining of budget
          }
        }
      } with {
        await @checks_timeout after(30s)
        return Rejected { req, reason: "checks_timed_out" }
      }
    }

    // Stage 2: wait up to 24h for a valid approval (replays any Signal::Approve deferred in Checking)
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
  emit Host.log("approval_accepted", req)

  // Stage 3: bounded non-recoverable payout (<= 5 attempts) + durable NeedsReconciliation handoff
  checkpoint Paying(token, key) {
    loop (attempts: Nat = 1) {
      match await @send Host.bank_payout(token, amount, key, timeout: 10s) {
        Ok(receipt) => {
          emit Host.log("payout_paid", req)
          return Paid { req, receipt }
        }
        Fatal(why)   => return Rejected { req, reason: why }
        Retryable(_) => {
          if attempts >= 5 { return NeedsReconciliation { req, key } }
          await @backoff after(1s)
          continue (attempts + 1)
        }
        TimedOut | UncertainCrash => {
          match await @lookup Host.bank_lookup(key, timeout: 10s) {
            Found(receipt) => {
              emit Host.log("payout_paid", req)
              return Paid { req, receipt }
            }
            NotFound | Retryable(_) | TimedOut => {
              if attempts >= 5 { return NeedsReconciliation { req, key } }
              await @backoff after(1s)
              continue (attempts + 1)
            }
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
  Checking(c)        => Checking(c)                           // envelope preserves partial child results & original 30s deadline
  Checking@draining(d) => Checking@draining(d)                // lowered durable Draining frame
  WaitingApproval(w) => WaitingApproval { ..w, notes: None }
  Paying@send(p)     => Paying@send    { ..p, key: "payout:" + p.req }
  Paying@lookup(p)   => Paying@lookup  { ..p, key: "payout:" + p.req }
  Paying@backoff(p)  => Paying@backoff { ..p, key: "payout:" + p.req }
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

  assumes A1_atomic_db:       "Host withTransaction commits γ checkpoint + outbox atomically."
  assumes A2_bank_key_window: "Benchmark bank deduplicates `key` and serves `bank_lookup(key)` for >= 7 days."
  assumes A3_timer_progress:  "Host timers and remote call timeouts eventually fire."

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

## 8. Two real reactive protocols (comparing Bet 2 against Bet 1)

### A. Pi Durable `Writer` (pure immutable `loop` + `select` + `AttemptId` correlation)

```gamma
module Writer
version 1

external Storage {
  remote write_batch(payloads: List<Bytes>, timeout: Timeout)
    -> Done(CommitOutcome) | TimedOut | UncertainCrash
}

flow Writer() uses Storage, Inbox<@linear AdmittedPart>, Signal<StorageReceipt> {
  // Loop parameters carry immutable state + active batch_id — zero shared mutable variables
  loop (
    batch_id:  Option<AttemptId> = None,
    in_flight: List<@linear AdmittedPart> = [],
    queued:    List<@linear AdmittedPart> = [],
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
            let id = issue Storage.write_batch(payloads(batch), timeout: 10s)
            continue (Some(id), batch, [], {})
          }
        }
      Some(active_id) =>
        checkpoint Flushing(active_id, in_flight, queued, receipts) {
          select @wait {
            part = Inbox.recv() =>
              continue (Some(active_id), in_flight, queued.push(part), receipts)
            StorageReceipt(id, idx) = Signal::StorageReceipt =>
              if id == active_id { continue (Some(active_id), in_flight, queued, receipts.insert(idx)) }
              else               { continue (Some(active_id), in_flight, queued, receipts) }
            Storage.write_batch::Done(id, outcome) =>
              if id != active_id {
                continue (Some(active_id), in_flight, queued, receipts)
              } else {
                for part in in_flight { settle_part(part, receipts, outcome) }
                continue (None, [], queued, {})
              }
            Storage.write_batch::TimedOut(id) | Storage.write_batch::UncertainCrash(id) =>
              if id != active_id {
                continue (Some(active_id), in_flight, queued, receipts)
              } else {
                for part in in_flight { fail_part(part, "storage_uncertain") }
                for part in queued    { fail_part(part, "storage_uncertain") }
                continue (None, [], [], {})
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
  remote cas(epoch: Epoch, holder: NodeId, timeout: Timeout)
    -> Ok(Epoch) | StaleEpoch(Epoch) | TimedOut | UncertainCrash | Fatal(String)
}

type LeaseOutcome =
  | Expired   { last_seen: Epoch }
  | Uncertain { suspect_epoch: Epoch }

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

Bet 2 lowers into the **exact same** pure `init()` / `step(state, event)` functions and transactional-outbox TypeScript/Rust runner shown in [Bet 1 §9](gamma-guide-bet1-statechart.md#9-exact-generated-code--host-integration-typescript-and-rust). Your `γ` state/outbox store (`withTransaction`), `console.log` (`execEmit`), benchmark `bankClient` (`execRemote`), Express/Hono routes, and Rust `PayoutFlowHost` trait are **100% identical** — the host cannot even tell whether the machine was authored in Bet 1 or Bet 2.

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
