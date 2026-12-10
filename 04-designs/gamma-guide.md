# The `γ` Language — User’s Guide (Design Draft v0.1)

> **Status:** Speculative User’s Guide written *before* building the compiler or Lean 4 formalization. The syntax, CLI output, and generated code below are a concrete design proposal so we can judge readability, ergonomics, and host integration before writing a single line of implementation.

---

## 1. What `γ` is (and what it isn’t)

`γ` is a small, verification-oriented language for the **stateful, concurrent, durable, and distributed control plane** of a software system — the 5–15% of a codebase where crashes, retries, timeouts, partial failures, live upgrades, and cross-module invariants collide.

You do **not** write your web UI, HTTP routing, SQL drivers, or business glue in `γ`. You write small `.gamma` machines inside your existing TypeScript or Rust repository, and `gamma build` compiles them into clean, idiomatic TypeScript or Rust modules alongside an auto-generated deterministic fault simulator and formal verification model.

**Five rules define the language:**
1. **Ordinary data is pure and immutable** — zero hidden aliasing.
2. **All external interactions are explicit typed effects** — carrying deadlines, crash uncertainty, idempotency, and fencing tokens in their types.
3. **Protocol handles are strictly `@linear`** — you cannot silently drop a child task, lock, or pending recovery obligation on any return, error, or cancellation path.
4. **Every durable suspension point is an explicit, versioned state** — live `v1 → v2` upgrades are checked by the compiler.
5. **The human-reviewed contract stays small and uncheatable** — coding agents can rewrite the body freely as long as the compiler, prover, auto-simulator, and intent scenarios pass.

---

## 2. Core building blocks in 5 minutes

### Pure data & lightweight refinements
Ordinary data has value semantics (no shared mutable references). Lightweight refinements catch boundary mistakes statically:

```gamma
type RequestId = String
type Amount    = Int where self > 0
type TimeoutMs = Int where self > 0 && self <= 60_000
type Epoch     = Nat
```

### Sealed cross-module capability tokens
A module can export a `sealed type` that **only that module** can construct. Neither another `.gamma` module nor host TypeScript/Rust code can forge it:

```gamma
module Approval {
  pub sealed type ApprovedToken {
    request_id: RequestId,
    approver:   String,
    epoch:      Epoch,
  }

  // Only function capable of minting ApprovedToken
  pub fn verify_approval(req: RequestId, approver: String, sig: Bytes, epoch: Epoch)
      -> Result<ApprovedToken, AuthError> {
    if check_signature(req, approver, sig) {
      Ok(ApprovedToken { request_id: req, approver, epoch })
    } else {
      Err(AuthError::InvalidSignature)
    }
  }
}
```

### Typed effect physics (zero ambient I/O or clocks)
A function without an `effects(...)` clause is strictly `Pure` — it cannot read the clock, generate random numbers, or touch disk/network. External capabilities must be declared and carry their physical failure modes:

| Effect | Purpose | Forced by the compiler |
| --- | --- | --- |
| `Durable<S, V>` | Local atomic persistent state | Explicit named suspension states + total `migrate` on version bump |
| `Timed` | Any async / remote wait or RPC | Mandatory `timeout: TimeoutMs` + explicit `TimedOut` branch |
| `External` | Non-recoverable real-world side effect | Either a durable `idempotency_key` OR an explicit `UncertainCrash` reconciler |
| `Fenced<Epoch>` | Distributed shared-state write | Monotonic fencing epoch + explicit `StaleEpoch` branch |
| `Scope<R>` | Scoped resource capability (e.g. `FsWrite<Workspace>`) | Zero ambient authority; caller must pass scoped handle |

### `@linear` protocol obligations
Spawning foreground work or starting an in-flight I/O batch returns a `@linear` handle. Every control-flow path (normal exit, error, timeout, cancellation) **must consume it exactly once**:

```gamma
// `child` is @linear — returning without `join(child)` or `cancel_and_drain(child)`
// is a compile error.
let child: @linear Child<CheckResult> = spawn_child(BudgetCheck, req.id)
```

Because every unfinished obligation is tracked as a `@linear` token in the machine’s state, **`wake()` is generated automatically by the compiler** — a machine needs host wakeup if and only if it holds an active runnable obligation or due timer. `wake()` and `resume()` cannot drift apart.

---

## 3. Complete Example 1: Durable Approval + Parallel Checks + Payout

Here is one realistic durable workflow (`core/payout_flow.gamma`) showing the human contract, versioned states, `@linear` child tasks, timeout handling, non-recoverable external payout with crash reconciliation, supervision, and a `v1 → v2` live upgrade:

```gamma
module PayoutFlow
version 2

use Approval::{ApprovedToken}

// ------------------------------------------------------------------
// 1. HUMAN-OWNED CONTRACT (small, CODEOWNERS-protected)
// ------------------------------------------------------------------
contract {
  // Safety invariants (checked by SMT / Lean 4 + simulator)
  invariant no_payout_without_approval:
    always (state.payout_sent ==> state.approval_token.is_some())

  invariant no_terminal_with_live_children:
    always (state.is_terminal() ==> obligations.live_children() == 0)

  invariant at_most_once_payout:
    always (trace.count(External::Payout.committed) <= 1)

  // Temporal liveness (checked by TLA+ / Veil under fairness)
  liveness eventual_settlement:
    always (state.is_phase(Completing) ~> state.is_terminal())

  // Explicit environmental assumptions (Brooker-style assumption cards)
  assumes A1_durable_fsync:   "Local Durable<S> commits are atomic and survive power loss."
  assumes A2_idempotent_bank: "Payout API deduplicates requests sharing identical idempotency_key."
  assumes A3_clock_bounded:   "Host monotonic clock advances within +/-5% for approval deadlines."

  // Curated intent scenarios (VerifyThisBench guard against misaligned specs)
  scenario happy_path {
    given  Start(req = "r1", amount = 500)
    when   ChildDone(budget = Ok), ChildDone(compliance = Ok), Signal(Approve("alice"))
    expect Terminal(Paid("r1")), trace.contains_once(External::Payout)
  }

  scenario cancel_drains_children_and_blocks_payout {
    given  Start(req = "r2", amount = 500)
    when   ChildDone(budget = Ok), Signal(Cancel)
    expect ChildCancelled(compliance), Terminal(Cancelled), trace.never(External::Payout)
  }

  scenario crash_mid_external_payout_reconciles_once {
    given  State::Paying(req = "r3", key = "payout:r3")
    when   InjectCrashAfterExternalBeforeCommit, Reopen
    expect ReconciledOnce, Terminal(Paid("r3")), trace.count(External::Payout.committed) == 1
  }
}

// ------------------------------------------------------------------
// 2. VERSIONED DURABLE STATES & LIVE MIGRATION
// ------------------------------------------------------------------
supervision {
  restart_limit: 3,
  on_exhausted:  Fault(Reason::RestartLimit),
}

durable state v1 {
  Checking {
    req:        RequestId,
    amount:     Amount,
    budget:     @linear Child<CheckResult>,
    compliance: @linear Child<CheckResult>,
  }
  WaitingApproval { req: RequestId, amount: Amount, deadline: Instant }
  Paying          { req: RequestId, amount: Amount, token: ApprovedToken }
  Paid            { req: RequestId, receipt: ReceiptId }
  Rejected        { req: RequestId, reason: String }
  Cancelled       { req: RequestId }
}

durable state v2 {
  Checking {
    req:        RequestId,
    amount:     Amount,
    budget:     @linear Child<CheckResult>,
    compliance: @linear Child<CheckResult>,
  }
  WaitingApproval { req: RequestId, amount: Amount, deadline: Instant, notes: Option<String> }
  Paying          { req: RequestId, amount: Amount, token: ApprovedToken, key: IdempotencyKey }
  Paid            { req: RequestId, receipt: ReceiptId }
  Rejected        { req: RequestId, reason: String }
  Cancelled       { req: RequestId }
}

// Compiler verifies EVERY v1 suspension state maps cleanly into v2
migrate v1 -> v2 {
  Checking(c)        => Checking(c),
  WaitingApproval(w) => WaitingApproval { ..w, notes: None },
  Paying(p)          => Paying { ..p, key: derive_key("payout", p.req) },
  Paid(x)            => Paid(x),
  Rejected(x)        => Rejected(x),
  Cancelled(x)       => Cancelled(x),
}

// ------------------------------------------------------------------
// 3. TRANSITION LOGIC (agent-evolvable body)
// ------------------------------------------------------------------
effects(Durable<v2>, Timed, External::Payout)

machine PayoutFlow {
  on Start(req: RequestId, amount: Amount) -> v2::Checking {
    let budget     = spawn_child(BudgetCheck, req)
    let compliance = spawn_child(ComplianceCheck, req)
    commit v2::Checking { req, amount, budget, compliance }
  }

  on Checking(c) {
    // Both @linear children must be consumed on EVERY branch
    match join_fail_fast(c.budget, c.compliance, timeout: 30_000) {
      Ok((Pass, Pass)) => {
        let deadline = after(86_400_000) // 24h via Timed effect, never ambient clock
        commit v2::WaitingApproval { req: c.req, amount: c.amount, deadline, notes: None }
      }
      Ok((Fail(why), _)) | Ok((_, Fail(why))) => {
        // join_fail_fast already cancelled & drained the sibling linearly
        commit v2::Rejected { req: c.req, reason: why }
      }
      TimedOut(live_budget, live_compliance) => {
        drain_cancel(live_budget)
        drain_cancel(live_compliance)
        commit v2::Rejected { req: c.req, reason: "checks_timed_out" }
      }
      Cancelled(live_budget, live_compliance) => {
        drain_cancel(live_budget)
        drain_cancel(live_compliance)
        commit v2::Cancelled { req: c.req }
      }
    }
  }

  on WaitingApproval(w) {
    match await_signal(until: w.deadline) {
      Signal::Approve(approver, sig) => {
        match Approval::verify_approval(w.req, approver, sig, current_epoch()) {
          Ok(token) => {
            let key = derive_key("payout", w.req)
            commit v2::Paying { req: w.req, amount: w.amount, token, key }
          }
          Err(_) => commit v2::WaitingApproval(w) // ignore invalid approval
        }
      }
      Signal::Cancel => commit v2::Cancelled { req: w.req },
      TimedOut       => commit v2::Rejected  { req: w.req, reason: "approval_expired" },
    }
  }

  on Paying(p) {
    // Non-recoverable External effect: compiler requires `idempotency_key` + `UncertainCrash` handling
    match external External::Payout.send(
      token:           p.token,
      amount:          p.amount,
      idempotency_key: p.key,
      timeout:         10_000,
    ) {
      Ok(receipt)     => commit v2::Paid { req: p.req, receipt },
      Retryable(_)    => retry_after(1_000, p),
      Fatal(err)      => commit v2::Rejected { req: p.req, reason: err.code },
      TimedOut | UncertainCrash => {
        // Forced reconciliation branch on crash/timeout ambiguity
        match external External::Payout.lookup(idempotency_key: p.key, timeout: 10_000) {
          Ok(Some(receipt)) => commit v2::Paid { req: p.req, receipt },
          Ok(None)          => retry_after(1_000, p),
          _                 => retry_after(2_000, p),
        }
      }
    }
  }
}
```

### What `gamma check` rejects immediately (sloppy-agent mistakes caught at compile time)

1. **Forgotten child drain on cancel/timeout:**
   ```text
   error[E0204]: linear obligation `live_compliance` dropped without discharge
     --> core/payout_flow.gamma:119:9
      |  Cancelled(live_budget, live_compliance) => {
      |    drain_cancel(live_budget)
      |    commit v2::Cancelled { req: c.req }
      |           ^^^^^^^^^^^^^^^^^^^^^^^^^^^ `live_compliance` is still live here
      = help: call `drain_cancel(live_compliance)` before transitioning to terminal state.
   ```
2. **Ambient clock or hidden I/O:**
   ```text
   error[E0102]: ambient effect `SystemClock` is forbidden inside machine `PayoutFlow`
      = help: use the declared `Timed` effect (`after(ms)` / `await_signal(until:)`) so replay & simulation remain deterministic.
   ```
3. **Unbounded `await` without timeout:**
   ```text
   error[E0311]: `External::Payout.send` requires a positive `timeout: TimeoutMs` argument.
   ```
4. **Missing `UncertainCrash` / `idempotency_key` on `External`:**
   ```text
   error[E0318]: non-recoverable effect `External::Payout.send` must handle `UncertainCrash`
      = note: process crashes after external execution and before local commit are physically possible.
   ```
5. **Forgotten `v1` state in `migrate v1 -> v2`:**
   ```text
   error[E0401]: non-exhaustive migration from `v1` to `v2`: missing suspended state `v1::Paying`.
   ```
6. **Host or sibling module trying to skip approval:**
   ```text
   error[E0503]: cannot construct sealed type `Approval::ApprovedToken` outside module `Approval`.
   ```

---

## 4. Two Real Systems We Already Know Cold

### A. Pi Durable’s `Writer` (Group Commit) in `γ`
In `sloppy-pi-proofs`, shipping `Writer` had 4 failure-attribution bugs (deferred edits colliding with rejected storage calls) and our Dafny core’s JS wrapper still allowed 4 async-shell bugs (`SM1`–`SM4`). In `γ`, every admitted part is tracked inside a `@linear Batch` whose settlement order is checked by the compiler, and the async command runner is **generated** rather than hand-written:

```gamma
durable state BatchV1 {
  Idle
  Flushing {
    parts:    List<@linear AdmittedPart>,
    received: Set<PartIdx>,
    outcome:  CommitOutcome,   // Stored | Refused(idx) | Rejected(err)
  }
}

// Compiler law: cannot transition back to `Idle` while ANY `@linear AdmittedPart`
// remains unsettled (statically prevents SM4 stranded `#inFlight` / hung gates).
// Contract invariants:
//   - Held part ahead of Rejected Stored resolves cleanly (prevents Bug 1)
//   - Held part behind Rejected Stored never publishes (prevents Bug 2)
//   - Key unregistration command always precedes Publish command (prevents SM1)
```

### B. Brooker’s Distributed Fenced Lease Client in `γ`
In Marc Brooker’s Part II post-mortem, 34 of 35 real bugs were missing timeouts, retry storms, error-mapping glitches, and async cancellation/futurelock. In `γ`:

```gamma
effects(Timed, Fenced<Epoch>)

// Every store call carries a mandatory timeout AND returns an explicit UncertainCrash case
match fenced_cas(epoch: lease.epoch, expected: lease.token, timeout: cfg.cas_timeout) {
  Ok(next_epoch)         => Active { epoch: next_epoch, valid_until: send_time + cfg.ttl },
  StaleEpoch(observed)   => Expired { last_seen_epoch: observed },
  TimedOut | UncertainCrash =>
    // Compiler forces explicit uncertainty handling (Brooker's `cas_outcome` lesson):
    // never assume "not applied" after an ambiguous timeout or SDK retry!
    Uncertain { suspect_epoch: lease.epoch },
  Fatal(err)             => Failed(err),
}
```

---

## 5. Host Integration (TypeScript and Rust)

`gamma` is designed to drop cleanly into an existing TypeScript or Rust repo with **no custom runtime VM**.

### Project layout
```text
my-app/
├── core/
│   ├── approval.gamma
│   └── payout_flow.gamma
├── src/
│   ├── generated/                 # emitted by `gamma build` (do not hand-edit)
│   │   ├── payout_flow.ts         # types, opaque tokens, state machine, generated runner
│   │   └── payout_flow.host.ts    # minimal physical adapter interface to implement
│   ├── adapters/
│   │   └── sqlite_payout_host.ts  # dumb leaf I/O only (SQLite, Stripe SDK, timers)
│   └── server.ts                  # ordinary Express / Hono / Node app
└── package.json
```

### TypeScript host integration
Your hand-written adapter implements **only dumb physical leaves** — zero retry loops, zero `#inFlight` latches, zero `wake()` logic:

```ts
// src/adapters/sqlite_payout_host.ts
import {
  createPayoutFlow,
  type PayoutFlowHost,
  type ApprovedToken, // branded opaque type — host TS cannot forge it!
} from "../generated/payout_flow.ts";

const host: PayoutFlowHost = {
  // Durable<v2>: atomic local persistence
  loadState:   (id) => sqlite.load(id),
  commitState: (id, expectedVer, bytes) => sqlite.atomicSwap(id, expectedVer, bytes),

  // Timed: leaf timer / deadline primitive
  nowMonotonicMs: () => performance.now(),
  scheduleWake:   (atMs) => alarm.set(atMs),

  // External::Payout: leaf SDK calls with explicit idempotency key & timeout
  sendPayout: async ({ amount, idempotencyKey, timeoutMs }) => {
    const res = await stripe.payouts.create(
      { amount },
      { idempotencyKey, timeout: timeoutMs },
    );
    return classifyStripeResult(res); // Ok | Retryable | Fatal | TimedOut | UncertainCrash
  },
  lookupPayout: async ({ idempotencyKey, timeoutMs }) => {
    return stripe.payouts.lookupByKey(idempotencyKey, { timeout: timeoutMs });
  },
};

// Generated machine + runner — ordinary TypeScript API!
export const payoutFlow = createPayoutFlow(host);

// Host liveness (`wake()`) is derived automatically from live @linear obligations & timers
export async function canHostSleep(): Promise<boolean> {
  const status = await payoutFlow.wake();
  return !status.active;
}
```

### Rust host integration
When targeting Rust (`gamma build --target rust`), `gamma` emits zero-GC structs, a private-field newtype `ApprovedToken`, and a minimal `PayoutFlowHost` trait:

```rust
// src/main.rs — imports generated zero-overhead Rust module
use crate::generated::payout_flow::{PayoutFlow, PayoutFlowHost, ApprovedToken};

// `ApprovedToken` has private fields — impossible for host Rust code to forge!
let mut flow = PayoutFlow::open(sqlite_host).await?;
if flow.wake().active {
    flow.resume().await?;
}
```

---

## 6. Day-to-Day Developer & CI Workflow

Four commands integrate directly into your editor, `npm` / `cargo` scripts, and CI:

### 1. `gamma check` *(on save / LSP / every agent edit — < 1s)*
Checks pure value typing, closed effects, `@linear` obligation discharge, sealed capability tokens, and `v1 → v2` migration exhaustiveness.

```text
$ gamma check core/
  core/approval.gamma      OK (sealed: ApprovedToken)
  core/payout_flow.gamma   OK (v1 -> v2 migration total; 0 linear leaks; wake() derived)
Checked 2 modules in 0.14s.
```

### 2. `gamma build` *(part of `npm run build` / `cargo build` — ~1s)*
Emits clean target code + generated runner + host interface into `src/generated/`.

```text
$ gamma build --target ts --out src/generated core/
  emitted src/generated/approval.ts
  emitted src/generated/payout_flow.ts
  emitted src/generated/payout_flow.host.ts
Built in 0.31s.
```

### 3. `gamma test` *(part of `npm test` / `cargo test` — seconds)*
Automatically runs the **generated deterministic adversary simulator** (POSIX power-loss, `TimedOut`, `UncertainCrash`, cancellation at every yield, network partitions, rolling `v1 → v2` upgrades), the human-approved **intent scenarios**, and an **automatic mutant gate**:

```text
$ gamma test core/payout_flow.gamma
  Intent scenarios:      3/3 passed (happy_path, cancel_drains_children, crash_mid_payout)
  Deterministic sim:     500 seeds (POSIX power-loss, TimedOut, UncertainCrash, Cancel, v1->v2) -> 0 failures
  Mutation gate:         9/9 single-line contract/code mutants caught (0 false positives)
All checks passed in 4.2s.
```

If an agent introduces a subtle crash or cancel bug, `gamma test` prints a deterministic, replayable minimal counterexample:

```text
FAIL [seed=48192]: invariant `at_most_once_payout` violated
  Step 1: Start("r3", 500)                       -> Checking
  Step 2: ChecksPass + Approve("alice")          -> Paying(key="payout:r3")
  Step 3: External::Payout.send -> UncertainCrash (remote committed, local lost)
  Step 4: Reopen -> retry_after without lookup   -> External::Payout.send (DUPLICATE!)
Re-run: gamma test --seed 48192 core/payout_flow.gamma
```

### 4. `gamma verify` *(PR / CI gate)*
Exports and runs the formal **TLA+ / Veil / Lean 4** model (safety + temporal liveness `P ~> Q` + mechanical `#print axioms` audit), and runs **runtime trace validation** over your real SQLite/network integration tests:

```text
$ gamma verify core/payout_flow.gamma --traces test-traces/sqlite-run.jsonl
  Lean 4 / SMT proofs:   14/14 verified (0 errors; axioms: propext, Classical.choice, Quot.sound)
  TLA+ liveness check:   2,418 distinct states, 0 errors (eventual_settlement holds)
  Runtime trace check:   184 real SQLite events validated against PayoutFlow.tla (0 deviations)
Verification complete in 11.8s.
```

---

## 7. Open Design Questions to Red-Pen Before Building `γ0`

Before we formalize `γ0` in Lean 4 or write the first Rust compiler pass, five concrete design choices deserve scrutiny:

1. **Dynamic collections of `@linear` children:** In Example 1, `Checking` had *two fixed* `@linear` child fields (`budget`, `compliance`). Real schedulers (like Pi Durable) spawn a *dynamic* set of `0..N` children. How should `List<@linear Child<R>>` or `LinearMap<TaskId, Child<R>>` discharge cleanly without ugly syntax?
2. **Contract vs. implementation separation:** Should the human-owned `contract { ... }` live at the top of the same `.gamma` file (easier to read) or in a separate `payout_flow.contract.gamma` file (easier to lock via GitHub `CODEOWNERS` so agents can only touch the implementation file)?
3. **Syntax family:** Rust/ML-leaning syntax (shown above) vs. TypeScript-leaning syntax (lower onboarding friction for JS/TS teams)?
4. **First codegen target for `γ0`:** Start by emitting **TypeScript** first (so we can drop `γ0` directly into Pi Durable’s existing Vitest suite on Day 1!) and add **Rust** second — or emit Rust first?
5. **Distributed multi-node primitives in `γ0`:** Should `γ0` model multi-node actors/messages explicitly (`send(peer, msg)` with partitionable network effect), or start with shared-store fencing (`Fenced<Epoch>`) like Brooker’s `lease-client` and add explicit peer-to-peer message passing in `γ1`?
