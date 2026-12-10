# `γ` Guide — Bet 1: Minimal Statecharts + P Discipline

> **Status:** Design Candidate 1 (pre-implementation, illustrative syntax — not yet compiled). Compare apples-to-apples with [Bet 2: Synchronous Direct Flow](gamma-guide-bet2-syncflow.md) and the 7-model study in [02-studies/execution-models.md](../02-studies/execution-models.md).

`γ` is a small language for the **5–15% of a system that coordinates state, concurrency, crashes, timeouts, and live upgrades**.

You keep your HTTP server, UI, SQL queries, logging library, and cloud SDKs in ordinary TypeScript or Rust. You write your core state machines in `.gamma` files. `gamma build` compiles each machine into:
1. Plain TypeScript or Rust (a pure `step()` function plus a ~40-line runner — no VM, no big runtime).
2. An auto-generated deterministic fault simulator (crashes, torn writes, timeouts, cancels, live upgrades).
3. A formal TLA+ / Lean 4 model for unbounded safety and liveness checks.

---

## 1. The whole mental model in 30 seconds

A `γ` machine never calls `console.log`, Postgres, or Stripe directly. It is a pure function with **three parts**:

1. **States** — plain data saved in your database while the machine is waiting.
2. **Events (inputs)** — things that happen outside (`UserClicked`, `TimerFired`, `StripeReplied`).
3. **Commands (outputs)** — plain descriptions of side effects for your TypeScript/Rust app to run (`Log`, `SaveInvoice`, `CallStripe`).

```text
(CurrentState, Event)  --->  (NextState, [Commands])
```

Here is a complete 12-line machine — a one-shot reminder timer:

```gamma
module Reminder
version 1

external Host {
  emit notify(user: String, msg: String)   // fire-and-forget (e.g. console.log or push)
}

state v1 {
  Waiting { user: String, msg: String }
  Done
}

machine Reminder uses Host {
  on Start(user: String, msg: String) =>
    enter Waiting { user, msg }

  state Waiting(w) after 5s => Ring {
    on Ring   => { emit Host.notify(w.user, w.msg); enter Done }
    on Cancel => enter Done                // leaving Waiting auto-cancels the 5s timer
  }
}
```

Every larger machine in Bet 1 is built from the exact same loop.

---

## 2. Four ideas in plain English (zero jargon)

Before the reference table, here are the only four non-obvious concepts in `γ`, in plain words:

1. **`@linear` ("must be handled once, never silently dropped"):**
   If you start a background job or admit a write into a batch, you get a handle marked `@linear`. In TypeScript or Python, you can return early on an error and forget the handle — leaking an orphaned job or hanging a caller forever. Marking a value `@linear` gives the compiler one rule: **every code path (success, error, timeout, cancel) must explicitly finish or cancel it exactly once.**
2. **`sealed` ("only this file can create one"):**
   Same idea as a class with a private constructor. If module `Approval` defines `sealed type ApprovedToken`, **only functions inside `Approval` can mint an `ApprovedToken`**. Other modules (and host TS/Rust code) can pass it around, but cannot forge one to skip approval.
3. **`UncertainCrash` ("maybe the remote call happened before we died"):**
   You call `stripe.payout()`. Five milliseconds later your server loses power before the HTTP reply arrives. On reboot, did Stripe pay out or not? You don't know. Naming that outcome `UncertainCrash` makes the compiler force you to check (`lookup`) before retrying.
4. **Pure immutable values ("no sneaky shared mutation"):**
   Ordinary records, lists, and maps are immutable values — passing `order` to a helper function can never silently mutate the caller’s `order`. No `null`, no floats (which can diverge across runtimes), and deterministic sorted `Set`/`Map` iteration so replay never varies.

---

## 3. Keyword reference

Every keyword used in this guide fits in two small tables.

### Core language (17 keywords)

| Keyword | Plain meaning |
| --- | --- |
| `module`, `version`, `use` | Names a file, its durable schema version (`version 2`), and imports. |
| `type` | Declares a data type: record (AND), tagged enum (OR), or narrow `where` type. |
| `sealed` | Marks a `type` constructible only inside its own module. |
| `external` | Declares the outside world (`emit`, `local`, `remote` operations). |
| `state` | Declares all durable states for one version (`state v1 { ... }`). |
| `migrate` | Total function converting every suspended `v1` state into a `v2` state. |
| `machine` | Declares the transition logic for a module. |
| `group` | Wraps related states that share a transition (e.g. `on Cancel`) and exit cleanup. |
| `parallel` | Attaches fixed concurrent child tasks to a state; exiting drains any live child. |
| `on` | Handles an incoming event in the current state or group. |
| `enter` / `stay` | Saves the next durable state (`enter` changes state and resets timers; `stay` keeps state). |
| `after` | State-bound timer (`after 24h => Expired`), auto-cancelled on `enter` to another state. |
| `defer` / `ignore` | Explicitly postpones an event until the next state change (`defer`), or drops it (`ignore`). |
| `emit` / `local` / `issue` | Emits a fire-and-forget log (`emit`), same-DB SQL write (`local`), or async remote call (`issue`). |
| `let`, `match`, `for`, `fn`, `pub` | Local binding, exhaustive match, deterministic loop (consumes `@linear` lists), pure helper function, export. |

### Contract block (5 keywords — human-owned, `CODEOWNERS`-protected)

| Keyword | Plain meaning |
| --- | --- |
| `contract` | Small top-level specification block checked against the machine. |
| `invariant` | Safety rule that must hold in **every** reachable state (`always (...)`). |
| `liveness` | Progress rule checked under fairness (`A ~> B`: if `A` happens, `B` eventually happens). |
| `assumes` | Explicit environmental assumption (what the proof trusts about Postgres, clocks, or Stripe). |
| `scenario` | Concrete `given / when / expect` test guarding against misaligned specs. |

---

## 4. Types

`γ` has a small, strict value type system:

```gamma
// Primitives: Bool, Int, Nat (>= 0), String, Bytes, Duration (500ms, 10s, 24h), Instant
// Deterministic collections: List<T>, Set<T>, Map<K, V>, Option<T>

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

// Tagged enum (OR type — has exactly one variant; `match` must cover every variant)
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

**Dynamic collections of `@linear` handles:** When a machine manages `0..N` dynamic tasks or in-flight writes (not just two fixed children), put them in `List<@linear T>` or `Map<Id, @linear T>`. The collection itself becomes `@linear`: you cannot leave the state or return to `Idle` until a `for` loop consumes every element inside.

---

## 5. Integrating external side effects (`console.log`, DB writes, APIs)

A `.gamma` file has zero ambient I/O, clock, or randomness. **Every** external interaction is declared inside one `external` block using **three categories** that match physical failure reality:

| Category | Examples | Failure physics | Compiler rule |
| --- | --- | --- | --- |
| **`emit`** | `console.log`, `pino`, Prometheus metrics, OpenTelemetry spans | Best-effort, fire-and-forget. Runs *after* commit. Never returns data into `.gamma`. | Zero `timeout`, zero `UncertainCrash`. |
| **`local`** | `INSERT INTO invoices`, `UPDATE orders` in the **same** Postgres/SQLite DB as the machine | Runs inside the **same SQL transaction** as the machine’s state commit. Atomic: both commit or both roll back. | Zero `UncertainCrash`, zero network timeout. |
| **`remote`** | Stripe API, LLM call, email, S3, another microservice or separate DB | Runs **after** DB commit; result arrives later as an `Event`. Can time out or crash ambiguously. | Forces `timeout: Timeout` + `TimedOut` + `UncertainCrash` (unless marked `readonly`, which only forces `TimedOut`). |

```gamma
external Host {
  // 1. Observability (console.log / pino / metrics)
  emit log(event: String, req: RequestId)

  // 2. Local transactional DB write (same Postgres/SQLite transaction as `enter`)
  local mark_invoice_paying(req: RequestId, amount: Amount)
  local mark_invoice_paid(req: RequestId, receipt: ReceiptId)

  // 3. Remote external side effect (non-recoverable -> forces timeout + UncertainCrash)
  remote bank_payout(token: ApprovedToken, amount: Amount, key: String, timeout: Timeout)
    -> Ok(ReceiptId) | Retryable(String) | Fatal(String) | TimedOut | UncertainCrash

  // 4. Read-only remote lookup (safe to retry -> forces timeout + TimedOut, no UncertainCrash)
  remote readonly bank_lookup(key: String, timeout: Timeout)
    -> Found(ReceiptId) | NotFound | Retryable(String) | TimedOut
}
```

**What about `SELECT` (reading from your own DB)?**
Two simple rules — neither lets `.gamma` secretly run SQL mid-transition:
1. **Before dispatching:** Your HTTP handler runs `SELECT` in normal TS/Rust and passes the fetched values in on the `Event` (e.g., `Start(req, amount, customer_tier)`). Now it is part of the durable state and deterministic forever.
2. **Mid-workflow:** Declare a `remote readonly` query in `external`, `issue` it, and handle its reply as an `Event`.

---

## 6. How Bet 1 executes (and survives crashes)

1. **Exhaustive events (AWS P rule):** Every event that can arrive in a state must be handled (`on`), postponed until the next state change (`defer`), or explicitly dropped (`ignore`). Unhandled events are a compile error.
2. **Shared `group` transitions:** States inside `group Active { on Cancel => ... }` inherit `Cancel` without copy-pasting it across every substate.
3. **Scoped `parallel` children & `after` timers:** Leaving a `parallel` state automatically emits cancel-and-drain for any child still running. Leaving a state with `after 24h` automatically cancels the timer.
4. **Crash recovery lifecycle:**
   - *Crash before SQL `COMMIT`:* nothing changed; caller or timer retries cleanly.
   - *Crash after SQL `COMMIT`, before `remote` call ran:* on reboot, `wake()` sees the machine is in `Paying` and triggers recovery.
   - *Crash after `remote` call succeeded remotely, before reply committed:* on reboot, the runner delivers `UncertainCrash` (never silently retries `bank_payout`), forcing the `bank_lookup` reconciliation path.
   - *Unexpected adapter panic:* contained per machine instance with a bounded restart policy (`max_restarts`), escalating to `Faulted` instead of wedging sibling machines.
5. **Derived `wake()`:** The compiler generates `flow.wake()` mechanically — a machine needs wakeup if and only if it holds an active timer, an in-flight `remote` command, an undrained `@linear` obligation, or a deferred event ready to run. `wake()` and the machine cannot drift apart.

---

## 7. Complete Example 1: Durable Payout Flow (with `v1 → v2` upgrade)

```gamma
module PayoutFlow
version 2

use Approval::{ApprovedToken}

// ------------------------------------------------------------------
// 1. Durable states + total v1 -> v2 live migration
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
  Paying(p)          => Paying      { ..p, key: "payout:" + p.req }
  Reconciling(p)     => Reconciling { ..p, key: "payout:" + p.req }
  RetryWait(p)       => RetryWait   { ..p, key: "payout:" + p.req }
  Paid(x)            => Paid(x)
  Rejected(x)        => Rejected(x)
  Cancelled(x)       => Cancelled(x)
}

// ------------------------------------------------------------------
// 2. Machine transitions (pure, atomic, zero blocking)
// ------------------------------------------------------------------
machine PayoutFlow uses Host {
  on Start(req: RequestId, amount: Amount) => {
    emit Host.log("payout_started", req)
    enter Checking { req, amount }
  }

  group Active {
    // Shared across Checking and WaitingApproval; exiting Checking auto-drains live children
    on Cancel(s) => {
      emit Host.log("payout_cancelled", s.req)
      enter Cancelled { req: s.req }
    }

    state Checking(c)
      parallel {
        budget:     Child(BudgetCheck, c.req)
        compliance: Child(ComplianceCheck, c.req)
      }
      after 30s => CheckTimedOut
    {
      defer Approve // if approval arrives early, hold and replay upon entering WaitingApproval

      on parallel_done(Pass, Pass) =>
        enter WaitingApproval { req: c.req, amount: c.amount, notes: None }

      on parallel_any(Fail(why)) =>
        enter Rejected { req: c.req, reason: why } // sibling cancelled & drained automatically

      on CheckTimedOut =>
        enter Rejected { req: c.req, reason: "checks_timed_out" }
    }

    state WaitingApproval(w) after 24h => ApprovalExpired {
      on Approve(who: String, sig: Bytes, epoch: Epoch) =>
        match Approval::verify(w.req, who, sig, epoch) {
          Ok(token) => {
            let key = "payout:" + w.req
            emit  Host.log("approval_accepted", w.req)
            local Host.mark_invoice_paying(w.req, w.amount)          // atomic with `enter Paying`
            issue Host.bank_payout(token, w.amount, key, timeout: 10s)
            enter Paying { req: w.req, amount: w.amount, token, key }
          }
          Err(_) => {
            emit Host.log("approval_invalid", w.req)
            stay w
          }
        }

      on ApprovalExpired =>
        enter Rejected { req: w.req, reason: "approval_expired" }
    }
  }

  state Paying(p) {
    ignore Cancel // external payout is already in flight

    on Host.bank_payout::Ok(receipt) => {
      local Host.mark_invoice_paid(p.req, receipt)                   // atomic with `enter Paid`
      emit  Host.log("payout_paid", p.req)
      enter Paid { req: p.req, receipt }
    }
    on Host.bank_payout::Fatal(why)   => enter Rejected { req: p.req, reason: why }
    on Host.bank_payout::Retryable(_) => enter RetryWait(p)
    on Host.bank_payout::TimedOut | Host.bank_payout::UncertainCrash => {
      issue Host.bank_lookup(p.key, timeout: 10s)
      enter Reconciling(p)
    }
  }

  state Reconciling(p) {
    ignore Cancel
    on Host.bank_lookup::Found(receipt) => {
      local Host.mark_invoice_paid(p.req, receipt)
      enter Paid { req: p.req, receipt }
    }
    on Host.bank_lookup::NotFound | Host.bank_lookup::Retryable(_) | Host.bank_lookup::TimedOut =>
      enter RetryWait(p)
  }

  state RetryWait(p) after 1s => RetryNow {
    ignore Cancel
    on RetryNow => {
      issue Host.bank_payout(p.token, p.amount, p.key, timeout: 10s)
      enter Paying(p)
    }
  }
}

// ------------------------------------------------------------------
// 3. Human-owned contract
// ------------------------------------------------------------------
contract {
  invariant no_payout_without_approval:
    always (in Paying || in Paid ==> state.token.is_some())

  invariant no_terminal_with_live_children:
    always (is_terminal() ==> live_children() == 0)

  invariant at_most_once_payout:
    always (trace.count(Host.bank_payout.committed) <= 1)

  liveness eventual_settlement:
    always (in Paying ~> (in Paid || in Rejected))

  assumes A1_atomic_db:       "Host withTransaction commits state + local writes atomically."
  assumes A2_idempotent_bank: "Host.bank_payout deduplicates calls with identical keys."

  scenario cancel_mid_checks {
    given  Start("r1", 500)
    when   ChildDone(budget, Pass), Cancel
    expect ChildCancelled(compliance), in Cancelled("r1"), trace.never(Host.bank_payout)
  }

  scenario crash_during_payout_reconciles {
    given  in Paying("r2", key = "payout:r2")
    when   InjectCrashAfterExternalBeforeCommit, Reopen
    expect in Paid("r2"), trace.count(Host.bank_payout.committed) == 1
  }
}
```

---

## 8. Two real reactive protocols (where Bet 1 shines brightest)

### A. Pi Durable `Writer` (overlapping `Enqueue` + `Receipt` + dynamic `@linear` batch)

```gamma
state WriterV1 {
  Idle
  Flushing {
    in_flight: List<@linear AdmittedPart>   // every item MUST be settled before leaving Flushing
    queued:    List<@linear AdmittedPart>   // new arrivals queued while flush is in flight
    receipts:  Set<PartIdx>
  }
}

machine Writer uses Storage {
  on Idle + Enqueue(part: @linear AdmittedPart) => {
    issue Storage.write_batch([part.payload])
    enter Flushing { in_flight: [part], queued: [], receipts: {} }
  }

  state Flushing(f) {
    on Enqueue(part: @linear AdmittedPart) =>
      stay { ..f, queued: f.queued.push(part) }

    on Storage.Receipt(idx) =>
      stay { ..f, receipts: f.receipts.insert(idx) }

    on Storage.Done(outcome) => {
      // `for` consumes `f.in_flight` and discharges every @linear handle exactly once
      for part in f.in_flight {
        settle_part(part, f.receipts, outcome)
      }
      match f.queued {
        []   => enter Idle
        next => {
          issue Storage.write_batch(payloads(next))
          enter Flushing { in_flight: next, queued: [], receipts: {} }
        }
      }
    }
  }
}
```

### B. Brooker’s Distributed Fenced Lease Client (plain `remote`, zero extra keywords)

```gamma
external LeaseStore {
  remote cas(epoch: Epoch, holder: NodeId, timeout: Timeout)
    -> Ok(Epoch) | StaleEpoch(Epoch) | TimedOut | UncertainCrash | Fatal(String)
}

state LeaseV1 {
  Idle
  Renewing  { epoch: Epoch, sent_at: Instant }
  Active    { epoch: Epoch, valid_until: Instant }
  Uncertain { suspect_epoch: Epoch }
  Expired   { last_seen: Epoch }
}

machine LeaseClient(ttl: Duration) uses LeaseStore {
  state Renewing(r) {
    on LeaseStore.cas::Ok(next)                  => enter Active    { epoch: next, valid_until: r.sent_at + ttl }
    on LeaseStore.cas::StaleEpoch(seen)          => enter Expired   { last_seen: seen }
    on LeaseStore.cas::TimedOut | UncertainCrash => enter Uncertain { suspect_epoch: r.epoch }
    on LeaseStore.cas::Fatal(_)                  => enter Expired   { last_seen: r.epoch }
  }
}
```

---

## 9. Exact generated code & host integration (TypeScript and Rust)

`gamma build --target ts` emits **two plain things** into `src/generated/payout_flow.ts` — no VM, no hidden framework:

```ts
// 1. GENERATED pure transition function (zero I/O, exact mirror of the TLA+/Lean model)
export function step(state: State, event: Event): {
  nextState:   State;
  localWrites: LocalCmd[];    // `local` calls: run inside SAME SQL tx as commitState
  emits:       EmitCmd[];     // `emit` calls:  run after commit (console.log, metrics)
  remoteCalls: RemoteCmd[];   // `issue` calls: run after commit (Stripe, HTTP, children)
};

// 2. GENERATED ~35-line runner (eliminates hand-written async glue bugs)
export function createPayoutFlow(host: PayoutFlowHost) {
  async function dispatch(id: string, event: Event): Promise<State> {
    // A. Machine state + local SQL writes commit ATOMICALLY in one transaction
    const out = await host.withTransaction(async (tx) => {
      const row = await host.loadState(tx, id);         // SELECT ... FOR UPDATE
      const res = step(row.state, event);               // pure compiled γ code
      for (const w of res.localWrites) await host.execLocal(tx, w);
      await host.commitState(tx, id, row.ver, res.nextState);
      return res;
    });

    // B. Fire-and-forget logs / metrics (outside tx)
    for (const e of out.emits) host.execEmit(e);

    // C. Remote calls (after commit; replies feed back into dispatch)
    for (const r of out.remoteCalls) {
      if (r.kind === "Host.bank_payout") {
        const reply = await host.bankPayout(r);
        await dispatch(id, { kind: "Host.bank_payout", result: reply });
      }
      // ...bank_lookup, child spawns, state timers...
    }
    return out.nextState;
  }
  return { dispatch, wake: () => host.computeWake(/* compiler-derived predicate */) };
}
```

Your ordinary TypeScript app implements **only dumb leaves** — `console.log`, SQL, and Stripe SDK:

```ts
// src/adapters/postgres_host.ts
export const payoutFlow = createPayoutFlow({
  withTransaction: (fn) => pgPool.transaction(fn),
  loadState:       (tx, id) => tx.one("SELECT ver, state FROM gamma_flows WHERE id=$1 FOR UPDATE", [id]),
  commitState:     (tx, id, ver, state) => tx.none("UPDATE gamma_flows SET ver=ver+1, state=$3 WHERE id=$1 AND ver=$2", [id, ver, state]),

  execEmit: (e) => console.log(`[PayoutFlow] ${e.event}`, { req: e.req }),

  execLocal: async (tx, w) => {
    if (w.kind === "mark_invoice_paying")
      await tx.none("INSERT INTO invoices(req_id, amount, status) VALUES ($1,$2,'paying')", [w.req, w.amount]);
    if (w.kind === "mark_invoice_paid")
      await tx.none("UPDATE invoices SET status='paid', receipt=$2 WHERE req_id=$1", [w.req, w.receipt]);
  },

  bankPayout: async ({ amount, key, timeoutMs }) =>
    classify(await stripe.payouts.create({ amount }, { idempotencyKey: key, timeout: timeoutMs })),
  bankLookup: async ({ key, timeoutMs }) =>
    classifyLookup(await stripe.payouts.lookupByKey(key, { timeout: timeoutMs })),
});

// src/server.ts — ordinary HTTP handler, zero γ syntax
app.post("/payouts/:id/approve", async (req, res) => {
  const state = await payoutFlow.dispatch(req.params.id, {
    kind: "Approve", who: req.user.id, sig: req.body.sig, epoch: req.body.epoch,
  });
  res.json({ status: state.tag });
});
```

Targeting Rust (`gamma build --target rust`) emits the same pattern with zero GC: a `PayoutFlowHost` trait, a private-field newtype `ApprovedToken` that host Rust cannot forge, and `flow.dispatch(...)` / `flow.wake()`.

---

## 10. What `gamma` catches before code runs (and the 4 CLI commands)

- **`E0204` (`@linear` leak):** `Writer` returns to `Idle` without settling every `@linear AdmittedPart` in `f.in_flight`.
- **`E0318` (missing `UncertainCrash`):** `Paying` omits `Host.bank_payout::UncertainCrash` or omits `timeout`.
- **`E0401` (incomplete upgrade):** `migrate v1 -> v2` forgets `v1::Reconciling`.
- **`E0503` (forged `sealed` token):** `PayoutFlow` or host code tries to construct `ApprovedToken` directly.
- **`E0602` (unhandled event):** `Checking` neither handles, `defer`s, nor `ignore`s `Approve`.

Four commands plug into standard editor, `npm` / `cargo`, and CI workflows:
- `gamma check` (< 1s) — types, refinements, `@linear` discharge, exhaustive events, `sealed` tokens, total `migrate`.
- `gamma build --target ts|rust` — emits clean host module, opaque types, host adapter interface, and generated runner.
- `gamma test` — runs `scenario`s + auto-generated deterministic adversary simulator (crashes, torn writes, `TimedOut`, `UncertainCrash`, `Cancel`, `v1 → v2`) + 1-line mutant gate.
- `gamma verify` — exports & verifies TLA+ / Lean 4 safety + temporal liveness (`P ~> Q`), audits zero axioms/cheats, and validates real integration traces (`B_impl ⊆ B_spec`).

---

## 11. Honest trade-offs of Bet 1

- **Where Bet 1 wins:** Zero hidden compiler-synthesized stack frames; trivial `v1 → v2` migrations; exact 1-to-1 TLA+/Lean transition relation; natural fit for overlapping event multiplexers (`Writer`, `TaskScheduler`, Raft/leases) as well as workflows.
- **Where Bet 1 costs more:** Long 10-step linear workflows require naming each state variant and forwarding fields from state to state (though `group`, `parallel`, and `after` eliminate most classic FSM boilerplate). If real benchmarks show sequential workflow verbosity hurts, [Bet 2](gamma-guide-bet2-syncflow.md)’s direct-style `flow` can be layered on later (`γ1`) as pure compiler sugar lowering straight into Bet 1’s exact state IR.
