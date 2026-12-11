# `γ` Guide — Bet 1: Minimal Statecharts + P Discipline

> **Status:** Design Candidate 1 (pre-implementation, illustrative syntax — not yet compiled). Compare apples-to-apples with [Bet 2: Synchronous Direct Flow](gamma-guide-bet2-syncflow.md) and the 7-model study in [02-studies/execution-models.md](../02-studies/execution-models.md).

`γ` is a small language for the **5–15% of a system that coordinates state, concurrency, crashes, timeouts, and live upgrades**.

You keep your HTTP server, UI, SQL queries, logging library, and cloud SDKs in ordinary TypeScript or Rust. You write your core state machines in `.gamma` files. `gamma build` compiles each machine into:
1. Plain TypeScript or Rust (a pure `step()` function plus a ~50-line transactional-outbox runner — no VM, no big runtime).
2. An auto-generated deterministic fault simulator (crashes, torn writes, timeouts, cancels, live upgrades).
3. A formal TLA+ / Lean 4 model for unbounded safety and liveness checks.

---

## 1. The whole mental model in 30 seconds

A `γ` machine never calls `console.log`, Postgres, or a bank API directly. It is a pure function with **three parts**:

1. **States** — plain data saved in your database while the machine is waiting.
2. **Events (inputs)** — things that happen outside (`Approve`, `Cancel`, `TimerFired`, `BankReplied`).
3. **Commands (outputs)** — plain descriptions of side effects for your TypeScript/Rust app to run (`emit`, `send`).

```text
(CurrentState, Event)  --->  (NextState, [Commands])
```

Here is a complete one-shot reminder machine:

```gamma
module Reminder
version 1

type ReminderData {
  user: String
  msg:  String
}

external Host {
  emit notify(user: String, msg: String)   // fire-and-forget (e.g. console.log or push)
}

event {
  Cancel
}

state v1 {
  Waiting(ReminderData)
  terminal Done
}

machine Reminder uses Host {
  init(user: String, msg: String) =>
    enter Waiting(ReminderData { user: user, msg: msg })

  state Waiting(w) after 5s => Ring {
    on Ring   => { emit Host.notify(w.user, w.msg); enter Done }
    on Cancel => enter Done                // leaving Waiting auto-cancels the 5s timer
  }
}
```

Every larger machine in Bet 1 is built from the exact same loop.

---

## 2. Four ideas in plain English (zero jargon)

1. **`@linear` ("must be handled once, never silently dropped"):**
   If you start a background job or admit a write into a batch, you get a handle marked `@linear`. In TypeScript or Python, you can return early on an error and forget the handle — leaking an orphaned job or hanging a caller forever. Marking a value `@linear` gives the compiler one rule: **every code path (success, error, timeout, cancel) must explicitly finish or cancel it exactly once.**
2. **`sealed` ("only this file can create one"):**
   Same idea as a class with a private constructor. If module `Approval` defines `sealed type ApprovedToken`, **only functions inside `Approval` can mint an `ApprovedToken`**. Other modules (and host TS/Rust code) can pass it around, but cannot forge one to skip approval.
3. **`UncertainCrash` ("maybe the external call happened before we died"):**
   You call `bank.payout()`. Five milliseconds later your server loses power before the HTTP reply arrives. On reboot, did the bank pay out or not? You don't know. Naming that outcome `UncertainCrash` makes the compiler force you to check (`bank_lookup`) before retrying.
4. **Pure immutable values ("no sneaky shared mutation"):**
   Ordinary records, lists, and maps are immutable values — passing `order` to a helper function can never silently mutate the caller’s `order`. No `null`, no floats (which can diverge across runtimes), and deterministic sorted `Set`/`Map` iteration so replay never varies.

---

## 3. Five syntax rules (zero shortcuts, zero special cases)

Every line of `γ` obeys five uniform rules so code composes predictably and reads the same everywhere:

1. **Records (AND types) are always named `type Name { ... }`:** Constructed only with explicit fields (`CheckData { req: req, amount: amount }`). Updated (same type only) with one general expression operator: **`expr with { field: value }`**. No `..` spread syntax and no inline `{ ... }` inside `state`, `event`, or `enum`.
2. **Variants (OR types — enums, `event`, `state`) have only two forms:** unit (`Idle`, `Cancel`, `Pass`) or single payload (`Checking(CheckData)`, `Paying(PaymentV2)`, `Fail(String)`). Always constructed and matched as `Tag` or `Tag(x)`.
3. **`enter` and `stay` take the exact same thing — a full `State` value:** `enter <StateExpr>` transitions state (cancelling old timers and replaying deferred events); `stay <StateExpr>` stays in the current state variant (preserving timers, not replaying deferred events). No bare `stay` shortcut.
4. **External effects use two words (same in declaration and call):** `emit` (one-way fire-and-forget) and `send` (two-way async outbox command returning `AttemptId`; optional `readonly`).
5. **Parentheses `(...)` have one job:** calls and variant payloads (`fn(a, b)`, `Tag(x)`), plus arithmetic grouping. Keywords (`if`, `match`, `for`, `enter`, `stay`, `emit`, `send`) never wrap their operand in parentheses.

---

## 4. Keyword reference

### Control-plane keywords (specific to `γ`)

| Keyword | Plain meaning |
| --- | --- |
| `module`, `version`, `use` | Names a file, its durable schema version (`version 2`), and imports. |
| `type`, `sealed` | Declares a record (AND), tagged enum (OR), or narrow `where` type; `sealed` restricts construction to this module. |
| `external`, `emit`, `send`, `readonly` | Declares and invokes external operations: one-way `emit` or two-way outbox `send` (returning `AttemptId`; `readonly` for safe retries). |
| `event` | Declares the closed set of external input events a machine can receive (used for exhaustiveness checks). |
| `state`, `terminal` | Declares versioned durable states (`state v1 { ... }`), marks terminal states, and opens handler blocks inside `machine`. |
| `migrate` | Total function converting every suspended `v1` state into a `v2` state. |
| `machine`, `uses`, `init` | Declares the machine, the `external` interfaces it uses, and its one-time creation entry point (`init(...)`). |
| `group`, `parallel` | Optional sugar: `group` shares `on`/`ignore`/`defer` rules across states; `parallel` attaches fixed child tasks. |
| `on`, `defer`, `ignore` | Handles an event (`on`), buffers it until state change (`defer`), or drops it explicitly (`ignore`). |
| `enter`, `stay`, `after` | Transitions to a state (`enter <State>`), stays in current state (`stay <State>`), or binds a state timer (`after 24h => Event`). |

### Standard expression keywords (familiar from Rust / TypeScript)

| Keyword | Plain meaning |
| --- | --- |
| `let`, `if`, `else`, `match`, `for`, `fn`, `pub`, `where`, `with` | Local binding, branch, exhaustive match, deterministic loop (consumes `@linear` lists), pure helper, export, refinement predicate, record update (`r with { f: v }`). |

### Contract block (human-owned, `CODEOWNERS`-protected)

| Keyword | Plain meaning |
| --- | --- |
| `contract` | Small top-level specification block checked against the machine. |
| `invariant` | Safety rule that must hold in **every** reachable state (`always (...)`). |
| `liveness` | Progress rule checked under fairness (`A ~> B`: if `A` happens, `B` eventually happens). |
| `assumes` | Explicit environmental assumption (what the proof trusts about the DB, clocks, or external APIs). |
| `scenario` | Concrete `given / when / expect` test guarding against misaligned specs. |

---

## 5. Types & TypeScript ↔ Rust mapping

`γ` has a small, strict value type system separating **AND types** (records) from **OR types** (tagged enums):

```gamma
// Narrow types (refinements) — checked statically or validated once at the host boundary
type RequestId = String   where self.len > 0
type Amount    = Int      where self > 0
type Timeout   = Duration where self > 0ms && self <= 60s
type Epoch     = Nat

// Record (AND type — has all fields)
type Request {
  id:     RequestId
  amount: Amount
}

// Tagged enum (OR type — unit or single payload; `match` must cover every variant)
type CheckResult = Pass | Fail(String)

// Sealed token — only module Approval can construct ApprovedToken
module Approval {
  pub sealed type ApprovedToken {
    req:      RequestId
    approver: String
    epoch:    Epoch
  }

  pub fn verify(req: RequestId, approver: String, sig: Bytes, epoch: Epoch)
      -> Ok(ApprovedToken) | Err(String) { ... }
}
```

### Exact type spec & TypeScript ↔ Rust middle ground (zero-wrapper boundary)

To avoid slow runtime wrapper shims (like `BigNumber` or custom sequence classes) while targeting both TypeScript and Rust cleanly, every `γ` type maps to the exact native intersection of both languages:

| `γ` type | Exact spec | TypeScript emitted | Rust emitted | Conversion cost |
| --- | --- | --- | --- | --- |
| `Bool` | boolean | `boolean` | `bool` | Zero |
| `Int` / `Nat` | **53-bit safe integer** (`±(2^53−1)`) | `number` (no `BigInt`) | `i64` / `u64` (bounds-checked) | Zero |
| `Instant` / `Duration` | unsigned ms (`Nat`, ~285k years) | `number` | `u64` | Zero |
| `String` / `Bytes` | UTF-8 / raw bytes | `string` / `Uint8Array` | `String` / `Vec<u8>` | Zero |
| Record (**AND** type) | named fields (`type R { ... }`) | `{ readonly a: T; ... }` | `struct R { ... }` | Zero |
| Enum (**OR** type) | unit or single-payload (`Tag` / `Tag(T)`) | `{ tag: "Pass" } \| { tag: "Fail", value: string }` | `enum E { Pass, Fail(String) }` | Zero |
| `Option<T>` | present or absent | `T \| undefined` | `Option<T>` | Zero |
| `List<T>` | ordered array | `readonly T[]` | `Vec<T>` | Zero |
| `Map<K, V>` / `Set<T>` | deterministic sorted order | sorted entries helper | `BTreeMap` / `BTreeSet` | Tiny (control-plane maps hold ~2–50 items) |
| `sealed type` | opaque capability token | branded TS type (`unique symbol`) | `struct` with private fields | Zero (erased at runtime) |

Control-plane time is plain integer milliseconds (never calendar dates or timezones; calendar math stays in host TS/Rust). Complex parsing, crypto, or regexes stay in pure host FFI functions.

**Dynamic collections of `@linear` handles:** When a machine manages `0..N` dynamic tasks or in-flight writes, put them in `List<@linear T>` or `Map<Id, @linear T>`. The collection itself becomes `@linear`: you cannot leave the state or enter `Idle` until a `for` loop consumes every element inside.

---

## 6. Integrating external side effects (`console.log`, DB writes, APIs)

A `.gamma` file has zero ambient I/O, clock, or randomness — and **`γ` never assumes it shares a database or transaction with your application**. `γ` owns only its own state + outbox store (SQLite, Postgres, etc.). Every external interaction lives in one `external` block with **two** honest physical categories (plus pure host FFI for deterministic crypto/parsing):

| Category | Examples | Failure physics | Compiler rule |
| --- | --- | --- | --- |
| **`emit`** | `console.log`, `pino`, Prometheus metrics, OpenTelemetry spans | Best-effort, fire-and-forget. Runs *after* commit. Never returns data into `.gamma`. | Zero `timeout`, zero `UncertainCrash`. |
| **`send`** | **Your app’s own DB (`OrdersDB`)**, local SSD storage, microservices, bank API, LLM, email, S3 | Separate failure domain; runs *after* commit via durable outbox; returns an `AttemptId`; reply arrives as an event. | Forces `timeout: Timeout` + `TimedOut` + `UncertainCrash` (unless marked `readonly`, which only forces `TimedOut`). |

```gamma
external Host {
  // 1. Observability (console.log / pino / metrics)
  emit log(event: String, req: RequestId)

  // 2. Two-way async command (optional safe_until prevents outbox dispatch past key retention)
  send bank_payout(token: ApprovedToken, amount: Amount, key: String, timeout: Timeout, safe_until: Instant)
    -> Ok(ReceiptId) | Retryable(String) | Fatal(String) | TimedOut | Expired | UncertainCrash

  // 3. Read-only async lookup (safe to retry -> forces timeout + TimedOut, no UncertainCrash)
  send readonly bank_lookup(key: String, timeout: Timeout)
    -> Found(ReceiptId) | NotFound | Retryable(String) | TimedOut
}
```

**Writing or reading your application’s own DB:**
- **Writes (`INSERT` / `UPDATE`):** Either declare them as idempotent `send` commands (e.g., `INSERT … ON CONFLICT DO NOTHING` — works identically whether your app DB is the same Postgres, another Postgres, DynamoDB, or a microservice), or let your app read/project `γ`’s committed state directly. *(Tradeoff: keeping `γ`’s store separate cleanly avoids assuming a shared DB connection, at the real architectural cost that workflows requiring atomic updates to both workflow state and app tables in one DB transaction must use either a shared-store projection or idempotent `send` + reconciliation.)*
- **Reads (`SELECT`):** Either read in your HTTP handler before calling `create`/`dispatch` and pass values in via `init(...)` or an `event`, or declare a `send readonly` query so replay always sees the exact recorded result.

---

## 7. How Bet 1 executes (and survives crashes)

1. **One-time creation (`init`) & exhaustive events (AWS P rule):** A machine instance is created once via `init(...)`. Thereafter, every non-`terminal` state must explicitly handle (`on`), postpone (`defer`), or drop (`ignore`) every declared `event` (plus any timer or `send` reply active in that state). States marked `terminal` automatically ignore all further events and cannot hold live children or timers.
2. **Shared `group` transitions & durable `Draining`:** A `group` lets multiple states share common `on`/`ignore`/`defer` rules without copy-pasting. Crucially, if live children exist when `Cancel`, `CheckTimedOut`, or fail-fast `Fail` fires, the machine **does not** persist terminal `Cancelled`/`Rejected` yet — it persists an explicit durable **`Draining`** state (with cancel intents in the durable outbox) and enters the terminal state only once every live child settles.
3. **Full outbox attempt lifecycle (`Pending → Dispatched(bootId, claimGen, leaseUntil) → Settled | Cancelled`):** Every `send` returns a monotonic `AttemptId` and writes a `Pending` intent (plus optional absolute `safe_until` expiry) inside the same transaction as `init`/`enter`/`stay`. Every claim increments a monotonic **`claimGen`**. When a reply arrives, **one atomic transaction** in `dispatch()` consumes `eventId`, retires `(attemptId, claimGen)` (rejecting stale replies from reclaimed `readonly` workers as well as duplicates), saves `defer`red events into a durable `deferred_inbox` (replaying them automatically on state transitions), commits `nextState` + timers, cancels obsolete intents, and inserts new `Pending` intents.
4. **Upgrade envelope preservation (`v1 → v2`):** An exhaustive `migrate` covers state variants, while the durable envelope around the state preserves **partial child results, original absolute `deadline_at` timestamps (never reset on upgrade), deferred inbox events, and pending outbox `(AttemptId, claimGen)` state**.
5. **Crash recovery, expired intents & derived `wake()`:**
   - *Crash before commit:* nothing changed; caller or outbox retries cleanly.
   - *Crash after commit, before `send` ran:* the durable outbox still holds `Pending` (`wake()` returns `RunnableNow`). `pumpOutbox()` checks a **fresh** `host.nowMs() >= safe_until` immediately before dispatch (and forwards `safe_until` to the provider as `expires_at`), delivering `Expired` instead of sending past cutoff.
   - *Crash after a `send` was marked `Dispatched(bootId, claimGen, leaseUntil)`, before reply committed:* on reboot (new `bootId` or expired lease), `pumpOutbox()` resets `readonly` intents to `Pending` (so the next claim gets `claimGen + 1`, fencing out any late reply from the old worker) and synthesizes `UncertainCrash(attemptId, claimGen)` for non-`readonly` intents.
   - *Derived `wake()`:* returns `RunnableNow | DueAt(Instant) | Blocked` mechanically from persisted state, pending/expired/abandoned outbox rows, deferred inbox events, and earliest absolute timer deadline.

---

## 8. Complete Example 1: Durable Payout Flow (with `v1 → v2` upgrade)

```gamma
module PayoutFlow
version 2

use Approval::{ApprovedToken}

// ------------------------------------------------------------------
// 1. Named records (AND types) + closed event enum (OR type)
// ------------------------------------------------------------------
type DrainTarget    = ToCancelled | ToRejected(String)
type ApproveInput   { who: String, sig: Bytes, epoch: Epoch, at: Instant }

type CheckData      { req: RequestId, amount: Amount }
type DrainData      { req: RequestId, target: DrainTarget }
type ApprovalDataV1 { req: RequestId, amount: Amount }
type ApprovalDataV2 { req: RequestId, amount: Amount, notes: Option<String> }
type PaymentV1      { req: RequestId, amount: Amount, token: ApprovedToken, attempts: Nat, safe_until: Instant }
type PaymentV2      { req: RequestId, amount: Amount, token: ApprovedToken, key: String, attempts: Nat, safe_until: Instant }
type PaidData       { req: RequestId, receipt: ReceiptId }
type RejectedData   { req: RequestId, reason: String }
type CancelData     { req: RequestId }
type ReconcileData  { req: RequestId, key: String }

event {
  Cancel
  Approve(ApproveInput)
}

// ------------------------------------------------------------------
// 2. Durable states + total v1 -> v2 live migration (zero `..` spread!)
// ------------------------------------------------------------------
state v1 {
  Checking(CheckData)
  Draining(DrainData)
  WaitingApproval(ApprovalDataV1)
  Paying(PaymentV1)
  Reconciling(PaymentV1)
  RetryWait(PaymentV1)
  terminal Paid(PaidData)
  terminal Rejected(RejectedData)
  terminal Cancelled(CancelData)
  terminal NeedsReconciliation(CancelData)
}

state v2 {
  Checking(CheckData)
  Draining(DrainData)
  WaitingApproval(ApprovalDataV2)
  Paying(PaymentV2)
  Reconciling(PaymentV2)
  RetryWait(PaymentV2)
  terminal Paid(PaidData)
  terminal Rejected(RejectedData)
  terminal Cancelled(CancelData)
  terminal NeedsReconciliation(ReconcileData)
}

fn upgrade_payment(p: PaymentV1) -> PaymentV2 {
  PaymentV2 {
    req:        p.req,
    amount:     p.amount,
    token:      p.token,
    key:        "payout:" + p.req,
    attempts:   p.attempts,
    safe_until: p.safe_until,
  }
}

migrate v1 -> v2 {
  Checking(c)            => Checking(c)                                // unchanged CheckData type
  Draining(d)            => Draining(d)                                // unchanged DrainData type
  WaitingApproval(w)     => WaitingApproval(ApprovalDataV2 { req: w.req, amount: w.amount, notes: None })
  Paying(p)              => Paying(upgrade_payment(p))
  Reconciling(p)         => Reconciling(upgrade_payment(p))
  RetryWait(p)           => RetryWait(upgrade_payment(p))
  Paid(x)                => Paid(x)
  Rejected(x)            => Rejected(x)
  Cancelled(x)           => Cancelled(x)
  NeedsReconciliation(x) => NeedsReconciliation(ReconcileData { req: x.req, key: "payout:" + x.req })
}

// ------------------------------------------------------------------
// 3. Machine transitions (pure, atomic, zero blocking)
// ------------------------------------------------------------------
machine PayoutFlow uses Host {
  init(req: RequestId, amount: Amount) => {
    emit Host.log("payout_started", req)
    enter Checking(CheckData { req: req, amount: amount })
  }

  state Checking(c)
    parallel {
      budget:     Child(BudgetCheck, c.req)
      compliance: Child(ComplianceCheck, c.req)
    }
    after 30s => CheckTimedOut
  {
    defer Approve // early approval buffers in durable inbox until WaitingApproval

    on parallel_done(Pass, Pass) =>
      enter WaitingApproval(ApprovalDataV2 { req: c.req, amount: c.amount, notes: None })

    // Fail-fast, timeout, and Cancel ALL enter durable Draining while any sibling is live
    on parallel_any(Fail(why)) =>
      enter Draining(DrainData { req: c.req, target: ToRejected(why) })

    on CheckTimedOut =>
      enter Draining(DrainData { req: c.req, target: ToRejected("checks_timed_out") })

    on Cancel => {
      emit Host.log("payout_cancelling", c.req)
      enter Draining(DrainData { req: c.req, target: ToCancelled })
    }
  }

  // Persisted while live children cancel & settle; terminal state only entered once all ack
  state Draining(d) {
    ignore Cancel, Approve
    on all_children_drained =>
      match d.target {
        ToCancelled     => enter Cancelled(CancelData { req: d.req })
        ToRejected(why) => enter Rejected(RejectedData { req: d.req, reason: why })
      }
  }

  state WaitingApproval(w) after 24h => ApprovalExpired {
    on Approve(a) =>
      match Approval::verify(w.req, a.who, a.sig, a.epoch) {
        Ok(token) => {
          let key        = "payout:" + w.req
          let safe_until = a.at + 6d                                   // strictly inside bank's 7-day key window (A2)
          emit Host.log("approval_accepted", w.req)
          send Host.bank_payout(token, w.amount, key, timeout: 10s, safe_until: safe_until)
          enter Paying(PaymentV2 {
            req: w.req, amount: w.amount, token: token, key: key, attempts: 1, safe_until: safe_until,
          })
        }
        Err(_) => {
          emit Host.log("approval_invalid", w.req)
          stay WaitingApproval(w)
        }
      }

    on Cancel => {
      emit Host.log("payout_cancelled", w.req)
      enter Cancelled(CancelData { req: w.req })                       // safe: 0 live children here
    }

    on ApprovalExpired =>
      enter Rejected(RejectedData { req: w.req, reason: "approval_expired" })
  }

  // Shared group: once external payout begins, Cancel and Approve are ignored across all three states
  group Settling {
    ignore Cancel, Approve

    state Paying(p) {
      on Host.bank_payout::Ok(receipt) => {
        emit Host.log("payout_paid", p.req)
        enter Paid(PaidData { req: p.req, receipt: receipt })
      }
      on Host.bank_payout::Fatal(why) =>
        enter Rejected(RejectedData { req: p.req, reason: why })
      on Host.bank_payout::Expired =>
        enter NeedsReconciliation(ReconcileData { req: p.req, key: p.key })
      on Host.bank_payout::Retryable(_) =>
        if p.attempts >= 5 { enter NeedsReconciliation(ReconcileData { req: p.req, key: p.key }) }
        else               { enter RetryWait(p) }
      on Host.bank_payout::TimedOut | Host.bank_payout::UncertainCrash => {
        send Host.bank_lookup(p.key, timeout: 10s)
        enter Reconciling(p)
      }
    }

    state Reconciling(p) {
      on Host.bank_lookup::Found(receipt) => {
        emit Host.log("payout_paid", p.req)
        enter Paid(PaidData { req: p.req, receipt: receipt })
      }
      on Host.bank_lookup::NotFound | Host.bank_lookup::Retryable(_) | Host.bank_lookup::TimedOut =>
        if p.attempts >= 5 { enter NeedsReconciliation(ReconcileData { req: p.req, key: p.key }) }
        else               { enter RetryWait(p) }
    }

    state RetryWait(p) after 1s => RetryNow(Instant) {
      on RetryNow(now) =>
        // Never dispatch a retry after safe_until (< 7-day key retention), preventing post-outage double payouts
        if now >= p.safe_until {
          enter NeedsReconciliation(ReconcileData { req: p.req, key: p.key })
        } else {
          send Host.bank_payout(p.token, p.amount, p.key, timeout: 10s, safe_until: p.safe_until)
          enter Paying(p with { attempts: p.attempts + 1 })
        }
    }
  }
}

// ------------------------------------------------------------------
// 4. Human-owned contract
// ------------------------------------------------------------------
contract {
  // ApprovedToken is `sealed` to Approval, so every bank_payout call proves valid approval for this req
  invariant payout_matches_approved_request:
    always (in Paying ==> state.token.req == state.req)

  invariant no_terminal_with_live_children:
    always (is_terminal() ==> live_children() == 0)

  invariant at_most_once_payout:
    always (trace.count(Host.bank_payout.committed) <= 1)

  // Follows mechanically from bounded attempts (<= 5) + bounded call/retry timers (A1, A3),
  // even under permanent bank outages (settles into NeedsReconciliation rather than looping forever)
  liveness eventual_settlement:
    always (in Paying ~> (in Paid || in Rejected || in NeedsReconciliation))

  assumes A1_atomic_db:             "Host withTransaction commits γ state + timers + deferred inbox + outbox atomically."
  assumes A2_bank_key_window:       "Benchmark bank deduplicates `key` and serves `bank_lookup(key)` for >= 7 days."
  assumes A3_timer_progress:        "Host timers and external call timeouts eventually fire."
  assumes A4_bounded_dispatch_delay:"Bank enforces `expires_at <= safe_until`, OR worker pause + transit stays < 24h (buffer between 6d safe_until and 7d retention)."

  scenario cancel_mid_checks_drains_first {
    given  Init("r1", 500)
    when   ChildDone(budget, Pass), Cancel
    expect in Draining("r1"), ChildCancelIssued(compliance)
    when   ChildSettled(compliance, Cancelled)
    expect in Cancelled("r1"), live_children() == 0, trace.never(Host.bank_payout)
  }

  scenario upgrade_mid_checks_crash_and_dup_reply {
    given  v1::Checking("r2", 500), ChildDone(budget, Pass)
    when   Upgrade(v1 -> v2), InjectCrash, Reopen,
           ChildDone(compliance, Pass, dup = 2, near_original_deadline = true)
    expect in WaitingApproval("r2"), original_deadline_preserved, duplicate_reply_ignored
  }

  scenario crash_during_payout_reconciles {
    given  in Paying("r3", key = "payout:r3")
    when   InjectCrashAfterExternalBeforeCommit, Reopen
    expect in Paid("r3"), trace.count(Host.bank_payout.committed) == 1
  }
}
```

---

## 9. Two real reactive protocols (where Bet 1 shines brightest)

### A. Pi Durable `Writer` (overlapping `Enqueue` + `StorageReceipt` + `AttemptId` correlation)

```gamma
module Writer
version 1

type BatchDone    { batch_id: AttemptId, outcome: CommitOutcome }
type ReceiptEvent { batch_id: AttemptId, idx: PartIdx }

type FlushData {
  batch_id:  AttemptId                    // correlates Storage replies to THIS batch only
  in_flight: List<@linear AdmittedPart>   // every item MUST be settled before leaving Flushing
  queued:    List<@linear AdmittedPart>   // new arrivals queued while flush is in flight
  receipts:  Set<PartIdx>
}

external Storage {
  send write_batch(payloads: List<Bytes>, timeout: Timeout)
    -> Done(BatchDone) | TimedOut(AttemptId) | UncertainCrash(AttemptId)
}

event {
  Enqueue(@linear AdmittedPart)
  StorageReceipt(ReceiptEvent)            // incremental durability receipt streamed before Done
}

state v1 {
  Idle
  Flushing(FlushData)
}

machine Writer uses Storage {
  init() => enter Idle

  state Idle {
    ignore StorageReceipt
    on Enqueue(part) => {
      let id = send Storage.write_batch([part.payload], timeout: 10s)
      enter Flushing(FlushData { batch_id: id, in_flight: [part], queued: [], receipts: {} })
    }
  }

  state Flushing(f) {
    on Enqueue(part) =>
      stay Flushing(f with { queued: f.queued.push(part) })

    // Stale receipts or completions from an older AttemptId are ignored deterministically
    on StorageReceipt(r) =>
      if r.batch_id == f.batch_id {
        stay Flushing(f with { receipts: f.receipts.insert(r.idx) })
      } else {
        stay Flushing(f)
      }

    on Storage.write_batch::Done(d) =>
      if d.batch_id != f.batch_id {
        stay Flushing(f)
      } else {
        for part in f.in_flight { settle_part(part, f.receipts, d.outcome) }
        match f.queued {
          []   => enter Idle
          next => {
            let id = send Storage.write_batch(payloads(next), timeout: 10s)
            enter Flushing(FlushData { batch_id: id, in_flight: next, queued: [], receipts: {} })
          }
        }
      }

    on Storage.write_batch::TimedOut(id) | Storage.write_batch::UncertainCrash(id) =>
      if id != f.batch_id {
        stay Flushing(f)
      } else {
        // Parts already confirmed in `f.receipts` resolve as stored; only unreceipted parts fail as uncertain
        for part in f.in_flight { settle_uncertain(part, f.receipts) }
        match f.queued {
          []   => enter Idle
          next => {
            let next_id = send Storage.write_batch(payloads(next), timeout: 10s)
            enter Flushing(FlushData { batch_id: next_id, in_flight: next, queued: [], receipts: {} })
          }
        }
      }
  }
}
```

> **Honest scope boundary of `@linear`:** `@linear` guarantees **every obligation handle is settled** on every path (preventing dropped children or hung callers), **not** that the settlement outcome value is right. Catching a bug like failing already-receipted parts on timeout still relies on `contract` invariants and independent trace tests.

### B. Brooker’s Distributed Fenced Lease Client (plain `send`, zero extra keywords)

```gamma
module LeaseClient
version 1

type RenewData   { epoch: Epoch, sent_at: Instant }
type ActiveLease { epoch: Epoch, valid_until: Instant }

external LeaseStore {
  send cas(epoch: Epoch, holder: NodeId, timeout: Timeout)
    -> Ok(Epoch) | StaleEpoch(Epoch) | TimedOut | UncertainCrash | Fatal(String)
}

event {
  Acquire(Instant)
}

state v1 {
  Idle(Epoch)
  Renewing(RenewData)
  Active(ActiveLease)
  terminal Uncertain(Epoch)
  terminal Expired(Epoch)
}

machine LeaseClient(holder: NodeId, ttl: Duration, cas_timeout: Timeout) uses LeaseStore {
  init(initial_epoch: Epoch) => enter Idle(initial_epoch)

  state Idle(epoch) {
    on Acquire(now) => {
      send LeaseStore.cas(epoch, holder, timeout: cas_timeout)
      enter Renewing(RenewData { epoch: epoch, sent_at: now })
    }
  }

  state Renewing(r) {
    ignore Acquire
    on LeaseStore.cas::Ok(next) =>
      enter Active(ActiveLease { epoch: next, valid_until: r.sent_at + ttl })
    on LeaseStore.cas::StaleEpoch(seen) =>
      enter Expired(seen)
    on LeaseStore.cas::TimedOut | LeaseStore.cas::UncertainCrash =>
      enter Uncertain(r.epoch)
    on LeaseStore.cas::Fatal(_) =>
      enter Expired(r.epoch)
  }

  state Active(a) after ttl => RenewDue(Instant) {
    ignore Acquire
    on RenewDue(now) => {
      send LeaseStore.cas(a.epoch, holder, timeout: cas_timeout)
      enter Renewing(RenewData { epoch: a.epoch, sent_at: now })
    }
  }
}
```

---

## 10. Exact generated code & host integration (TypeScript and Rust)

`gamma build --target ts` emits **two plain things** into `src/generated/payout_flow.ts` — no VM, no hidden framework, and **no in-memory-only command arrays**:

```ts
// 1. GENERATED pure functions (zero I/O, exact mirror of the TLA+/Lean model)
export function init(req: RequestId, amount: Amount): StepResult;
export function step(state: State, event: Event): StepResult;

type StepResult = {
  nextState:         State;
  deferred?:         boolean;        // true when `defer` buffered this event for a future state
  emits:             EmitCmd[];      // `emit` calls: run after commit (console.log, metrics)
  outboxCmds:        OutboxIntent[]; // `send`/cancel intents: PERSISTED in SAME tx (+ optional safeUntil)
  cancelledAttempts: AttemptId[];    // obsolete attempts cancelled by this transition
  timers:            TimerSpec[];    // updated absolute deadline_at timers for nextState
};

// 2. GENERATED transactional-outbox runner (RSM pattern — survives crash right after COMMIT)
export function createPayoutFlow(host: PayoutFlowHost) {
  // Shared persistence helper used by BOTH create() and dispatch() so initial timers are never lost
  async function persistTransition(
    tx: Tx, id: string, expectedVer: number | null, res: StepResult,
  ): Promise<void> {
    await host.cancelObsoleteIntents(tx, id, res.cancelledAttempts);
    await host.appendOutbox(tx, id, res.outboxCmds);    // durable Pending rows (+ optional safeUntil)
    if (expectedVer === null) {
      await host.insertEnvelope(tx, id, res.nextState, res.timers);
    } else {
      await host.commitEnvelope(tx, id, expectedVer, res.nextState, res.timers);
    }
  }

  async function create(id: string, req: RequestId, amount: Amount): Promise<State> {
    const out = await host.withTransaction(async (tx) => {
      const res = init(req, amount);
      await persistTransition(tx, id, null, res);       // commits initial state, timers, AND outbox!
      return res;
    });
    for (const e of out.emits) host.execEmit(e);
    await pumpOutbox(id);
    return out.nextState;
  }

  async function dispatch(id: string, event: Event): Promise<State> {
    // A. ONE atomic transaction consumes inbound event, retires (attemptId, claimGen),
    //    buffers deferred events or replays deferred_inbox on state change, and commits state+timers+outbox
    const out = await host.withTransaction(async (tx) => {
      const row = await host.loadEnvelope(tx, id);      // state, ver, timers
      if (event.eventId && await host.isEventConsumed(tx, id, event.eventId)) {
        return { nextState: row.state, emits: [] };     // drop duplicate inbound event
      }
      if (event.attemptId !== undefined) {
        // Requires BOTH attemptId AND claimGen to match (fences out late replies from reclaimed readonly claims)
        const retired = await host.retireAttempt(tx, id, event.attemptId, event.claimGen!);
        if (!retired) return { nextState: row.state, emits: [] };
      }

      const res = step(row.state, event);               // pure compiled γ code
      if (event.eventId) await host.markEventConsumed(tx, id, event.eventId);

      if (res.deferred) {
        await host.enqueueDeferred(tx, id, event);      // persisted in deferred_inbox until state changes
        return { nextState: row.state, emits: [] };
      }

      let curState = res.nextState;
      let curVer   = row.ver;
      const emits  = [...res.emits];
      await persistTransition(tx, id, curVer, res);
      curVer += 1;

      // On every state change (`enter`), replay buffered deferred events FIFO until fixed point
      let prevTag = row.state.tag;
      while (curState.tag !== prevTag) {
        prevTag = curState.tag;
        const pending = await host.takeDeferred(tx, id);
        const stillDeferred: Event[] = [];
        for (let i = 0; i < pending.length; i++) {
          const deferredEv = pending[i];
          const dRes = step(curState, deferredEv);
          if (dRes.deferred) {
            stillDeferred.push(deferredEv);
          } else {
            await persistTransition(tx, id, curVer, dRes);
            curState = dRes.nextState;
            curVer += 1;
            emits.push(...dRes.emits);
            if (curState.tag !== prevTag) {
              stillDeferred.push(...pending.slice(i + 1)); // preserve FIFO order for next state
              break;
            }
          }
        }
        for (const ev of stillDeferred) await host.enqueueDeferred(tx, id, ev);
      }
      return { nextState: curState, emits };
    });

    // B. Fire-and-forget logs / metrics (outside tx)
    for (const e of out.emits) host.execEmit(e);

    // C. Drain durable outbox (also called automatically on reboot when wake() === "RunnableNow")
    await pumpOutbox(id);
    return out.nextState;
  }

  async function pumpOutbox(id: string): Promise<void> {
    // 1. Recover abandoned Dispatched rows (dead bootId or expired lease)
    for (const stale of await host.findAbandonedDispatched(id, host.bootId, host.nowMs())) {
      if (stale.readonly) {
        await host.resetToPending(id, stale.attemptId); // next claim gets claimGen + 1 (fences old worker!)
      } else {
        await dispatch(id, {
          kind: stale.kind, attemptId: stale.attemptId, claimGen: stale.claimGen,
          result: { tag: "UncertainCrash" },
        });
      }
    }

    // 2. Claim Pending rows (Pending -> Dispatched(bootId, claimGen + 1, leaseUntil))
    for (const item of await host.claimPendingOutbox(id, host.bootId, host.nowMs())) {
      // Fresh timestamp check immediately before send (reduces pause-TOCTOU; pair with provider expires_at / A4)
      if (item.safeUntil !== undefined && host.nowMs() >= item.safeUntil) {
        await dispatch(id, {
          kind: item.kind, attemptId: item.attemptId, claimGen: item.claimGen,
          result: { tag: "Expired" },
        });
        continue;
      }
      const reply = await host.execSend(item);          // forwards item.safeUntil as provider expires_at
      await dispatch(id, {
        kind: item.kind, attemptId: item.attemptId, claimGen: item.claimGen, result: reply,
      });
    }
  }

  // Derived mechanically from persisted state, pending/crashed outbox, deferred inbox, & timers
  async function wake(id: string): Promise<"RunnableNow" | { dueAt: number } | "Blocked"> {
    return host.deriveWake(id);
  }
  return { create, dispatch, pumpOutbox, wake };
}
```

Your ordinary TypeScript app implements **only dumb leaves** — `console.log`, `γ`’s own state/outbox store, and a bank client with an explicit key-retention/lookup contract *(note: real Stripe v1 retrieves by `payout_id` and prunes idempotency keys after ~24h, so a real Stripe adapter stores `payout_id` or bounds reconciliation within key retention rather than assuming `lookupByKey`)*:

```ts
// src/adapters/postgres_host.ts (in production, store methods come from drop-in `@gamma/postgres` / `@gamma/sqlite`)
export const payoutFlow = createPayoutFlow({
  bootId:                  processBootId,
  nowMs:                   () => Date.now(),
  withTransaction:         (fn) => pgPool.transaction(fn),
  insertEnvelope:          (tx, id, state, timers) => insertEnvelopeRow(tx, id, state, timers),
  loadEnvelope:            (tx, id) => tx.one("SELECT * FROM gamma_flows WHERE id=$1 FOR UPDATE", [id]),
  isEventConsumed:         (tx, id, eventId) => checkConsumed(tx, id, eventId),
  markEventConsumed:       (tx, id, eventId) => insertConsumed(tx, id, eventId),
  enqueueDeferred:         (tx, id, event) => insertDeferredRow(tx, id, event),
  takeDeferred:            (tx, id) => popDeferredRowsFifo(tx, id),
  retireAttempt:           (tx, id, attemptId, claimGen) => retireOutboxRow(tx, id, attemptId, claimGen),
  cancelObsoleteIntents:   (tx, id, ids) => cancelOutboxRows(tx, id, ids),
  appendOutbox:            (tx, id, cmds) => insertOutboxRows(tx, id, cmds),
  commitEnvelope:          (tx, id, ver, state, timers) => updateEnvelope(tx, id, ver, state, timers),
  findAbandonedDispatched: (id, bootId, now) => queryAbandonedRows(pgPool, id, bootId, now),
  resetToPending:          (id, attemptId) => resetOutboxRow(pgPool, id, attemptId),
  claimPendingOutbox:      (id, bootId, now) => claimOutboxRowsIncrementGen(pgPool, id, bootId, now),
  deriveWake:              (id) => queryWakeStatus(pgPool, id),

  execEmit: (e) => console.log(`[PayoutFlow] ${e.event}`, { req: e.req }),

  execSend: async (item) => {
    if (item.kind === "Host.bank_payout")
      return classify(await bankClient.createPayout(item.amount, {
        clientKey: item.key, timeoutMs: item.timeoutMs, expiresAtMs: item.safeUntil,
      }));
    if (item.kind === "Host.bank_lookup")
      return classifyLookup(await bankClient.lookupByClientKey(item.key, { timeoutMs: item.timeoutMs }));
    throw new Error(`unknown send command: ${item.kind}`);
  },
});

// src/server.ts — ordinary HTTP handlers, zero γ syntax
app.post("/payouts", async (req, res) => {
  const state = await payoutFlow.create(req.body.id, req.body.id, req.body.amount);
  res.json({ status: state.tag });
});

app.post("/payouts/:id/approve", async (req, res) => {
  const state = await payoutFlow.dispatch(req.params.id, {
    eventId: req.header("idempotency-key"),
    kind: "Approve",
    value: { who: req.user.id, sig: req.body.sig, epoch: req.body.epoch, at: Date.now() },
  });
  res.json({ status: state.tag });
});
```

Targeting Rust (`gamma build --target rust`) emits the same pattern with zero GC: a `PayoutFlowHost` trait, a private-field newtype `ApprovedToken` that host Rust cannot forge, and `flow.create(...)` / `flow.dispatch(...)` / `flow.pump_outbox(...)` / `flow.wake(...)`.

---

## 11. What `gamma` catches before code runs (and the 4 CLI commands)

- **`E0204` (`@linear` leak):** `Writer` returns to `Idle` without settling every `@linear AdmittedPart` in `f.in_flight`, or `Checking` transitions straight to terminal `Cancelled` without durable `Draining`.
- **`E0318` (missing `UncertainCrash`):** `Paying` omits `Host.bank_payout::UncertainCrash` or omits `timeout`.
- **`E0401` (incomplete upgrade):** `migrate v1 -> v2` forgets `v1::Draining` or `v1::Reconciling`.
- **`E0503` (forged `sealed` token):** `PayoutFlow` or host code tries to construct `ApprovedToken` directly.
- **`E0602` (unhandled event):** `Checking` neither handles, `defer`s, nor `ignore`s `Approve`.

Four commands plug into standard editor, `npm` / `cargo`, and CI workflows (designed around hard speed NFRs — `sqlc`-fast, zero JVM startup lag):
- `gamma check` (**< 100 ms** NFR) — types, refinements, `@linear` discharge, exhaustive events, `sealed` tokens, total `migrate`.
- `gamma build --target ts|rust` (**< 200 ms** NFR) — emits readable, breakpoint-friendly host code, opaque types, and transactional-outbox runner (paired with drop-in SQLite/Postgres store adapters).
- `gamma test` (**< 5 s** local NFR) — runs `scenario`s + deterministic adversary simulator (crash-after-commit-before-dispatch, torn writes, stale/duplicate `AttemptId`s, `TimedOut`, `Expired`, `UncertainCrash`, `Cancel` draining, `v1 → v2`) + independent trace expectations + adapter & code mutants.
- `gamma verify` *(PR / CI gate)* — exports & verifies TLA+ / Lean 4 safety + temporal liveness (`P ~> Q`), audits zero axioms/cheats, and validates real integration traces (`B_impl ⊆ B_spec`).

---

## 12. What Bet 1 includes — and intentionally leaves out

Because `γ` draws from several language and systems traditions in [02-studies/systems-and-languages.md](../02-studies/systems-and-languages.md), this table pins down what Bet 1 actually takes versus what it leaves out on purpose:

| Lineage / topic | What Bet 1 **HAS** | What Bet 1 **DOES NOT have** (and why) |
| --- | --- | --- |
| **Effects** *(Koka, Haskell, ETAS)* | Closed effects via one `external` block (`emit`, `send` / `send readonly`) + pure host FFI. Zero ambient `Date.now()`, RNG, or hidden I/O; never assumes a shared DB transaction with your app. | **No algebraic effect handlers or delimited continuations** (`perform`/`resume`, captured stacks). Capturing stacks complicates `v1 → v2` upgrades and proofs. |
| **Erlang / OTP** *(processes, inbox, supervision, upgrades)* | Isolated durable state + sequential event inbox (`defer` = `postpone`, `after` = `state_timeout`), typed `v1 → v2` `migrate` (`code_change/3`), per-instance restart isolation, and durable child `Draining`. | **No BEAM VM, no green-thread runtime, no built-in Erlang cluster transport.** Machines compile to plain TS/Rust backed by your existing SQLite/Postgres DB; multi-node coordination uses the DB/outbox or `send` calls with `Epoch` fencing. |
| **Reliable State Machines** *(ECOOP 2019 / P#)* | Atomic transactional state + durable outbox with monotonic `AttemptId`s and deterministic stale-reply dropping. | No heavy custom actor framework — just a ~50-line generated SQL outbox runner. |
| **Rust / Austral / OCaml** *(ownership, linear, modules)* | Pure immutable values (no shared mutable state, no `null`), `@linear` only on obligation handles, `sealed` cross-module capability tokens, and simple `where` refinements. | **No Rust borrow checker / lifetimes (`'a`), no pointers, no Pony 6-level capabilities, no full dependent types.** Control-plane state is small, so value semantics stays simple. |
| **AWS P / Harel Statecharts** | Exhaustive `(State, Event)` discipline (`on` / `defer` / `ignore`); optional `group` and `parallel` sugar if earned by benchmarks. | **Not starting with nested statecharts in `γ0`.** Experiment 1 starts with a flat transition table first. |
| **Céu / Esterel & `djs`** *(`await`, `par`, `race`, stack capture)* | **None of this.** Bet 1 is strictly non-blocking `(State, Event) → (NextState, Commands)` with plain saved state rows (no stack serialization). | Straight-line `await`/`par`/`race` stays parked in [Bet 2](gamma-guide-bet2-syncflow.md) as a future frontend candidate only if Bet 1 earns its keep first. |
| **TLA+ / Lean 4 / Fault Simulation** | Small optional `contract` block (`invariant`, `liveness`, `assumes`, `scenario`), independent trace oracle, crash/timeout/duplicate-reply tests, and export to TLA+/Lean 4. | **No choreographies (Choral), no Datalog/Bloom, no automatic theorem proving over arbitrary host heap code.** |

**What Experiment 1 tests first (6 pieces only):** flat states + `migrate v1 -> v2`, `emit`/`send` commands, transactional outbox + `AttemptId`, `@linear` obligations + durable `Draining`, derived `wake()`, and exhaustive event handling. Everything else waits until those six pieces prove themselves against a handwritten TypeScript baseline ([03-bench/README.md](../03-bench/README.md)).

**Runtime & performance boundary:** The compiled `step()` function is a plain TS/Rust `switch` statement (~nanoseconds, zero VM). Durable workflows (`PayoutFlow`, `TaskScheduler`) pay one SQLite/Postgres transaction per state step (~0.2–2 ms — the same physical `fsync` cost any crash-safe engine pays, negligible next to bank/LLM/human waits). Tight inner loops stay in normal Rust/TS, and in-memory protocol machines (`Writer`, `LeaseClient`) can run the compiled pure `step()` directly in RAM without a local DB commit while keeping all static checks and fault tests.

---

## 13. Honest trade-offs of Bet 1

- **Where Bet 1 wins:** Zero hidden compiler-synthesized stack frames; trivial `v1 → v2` migrations; exact 1-to-1 TLA+/Lean transition relation; natural fit for overlapping event multiplexers (`Writer`, `TaskScheduler`, Raft/leases) as well as workflows.
- **Start flat in `γ0`:** Implementation should begin with a **flat explicit transition table** + durable transactional-outbox runner first, adding `group` and `parallel` sugar only where real benchmarks prove they remove genuine duplication.
- **Where Bet 1 costs more:** Long 10-step linear workflows require naming each state variant and forwarding fields from state to state. If real benchmarks show sequential workflow verbosity hurts (measured on **matched observable traces**), [Bet 2](gamma-guide-bet2-syncflow.md)’s direct-style `flow` can be layered on later (`γ1`) as pure compiler sugar lowering straight into Bet 1’s exact state IR.
