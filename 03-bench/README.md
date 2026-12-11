# Maintainability Benchmark (`03-bench/`)

Rather than debating languages in prose, `03-bench/` tests concrete implementations on a **shared transactional-outbox SQLite runner** against **independently written trace expectations, held-out faults, and adapter mutants** — letting empirical evidence decide whether `γ` earns its keep as a language/checker over a disciplined library.

---

## Shared ground rules (anti-blind-spot protocol)

1. **Shared durable SQLite runner:** Every compared stack runs on the **exact same** transactional-outbox SQLite runner (`withTransaction` committing state + local writes + durable outbox intents with monotonic `attempt_id`s + absolute `deadline_at` timers + deferred inbox; `pumpOutbox()` recovering `Pending` / `Dispatched → UncertainCrash`; `wake()` returning `RunnableNow | DueAt(Instant) | Blocked`).
2. **Independent behavioral oracle:** Expected traces and safety/liveness assertions are authored *independently* of any compiler IR or generated simulator (preventing shared-IR blind spots where buggy codegen and its generated simulator agree on the same bug).
3. **Held-out faults & adapter mutation gate:** Every suite must survive crashes *before commit*, *after commit / before dispatch*, and *after dispatch / before reply*, plus duplicate/stale `attempt_id` replies and clock jitter — **and** must catch deliberate 1-line mutations in both the application logic **and** the SQLite/host adapter.

---

## Experiment 1 — Library vs. Language Gate (Start Here)

**Target failure classes:** Pi Durable’s three `wake()` regressions (`S1`–`S3`), `Writer` stale-batch reply correlation (`attempt_id`), and durable `Draining` before terminal cancellation ([existing Pi experiments](https://github.com/miguelbranco80/sloppy-pi-proofs#3-experiments--03-experiments)).

**Two stacks compared head-to-head on the identical SQLite runner:**
1. **`03-bench/ts-baseline/`** — clean, idiomatic handwritten TypeScript reducer (best-practice library baseline; zero new language).
2. **`03-bench/gamma-bet1-flat/`** — minimal **flat** Bet 1 transition table + static checker (no `group`/`parallel` sugar yet) targeting the exact same runner.

**Four maintainability stress edits applied to both stacks:**
1. **Refactor:** Restructure internal state fields without changing external traces.
2. **Cross-cutting requirement change:** Add a new safety rule (e.g., *"never enter terminal state while a child cancel ack is still pending"* or *"never execute an external side effect after cancel"*).
3. **Live upgrade & crash:** Upgrade persisted `v1` state to `v2`, crash mid-recovery, and replay stale replies.
4. **Sloppy-agent PR:** Ask a coding agent to bolt on a quick feature clumsily (forgetting `wake()`, leaking an obligation, skipping `Draining`, ignoring `attempt_id`, or smuggling `Date.now()`).

**Explicit pass & decision criteria:**
- Both stacks must pass **100%** of the independent trace oracle, held-out fault schedules, and **100%** of planted logic + SQLite-adapter mutants.
- **Decision rule:** Flat Bet 1 earns its keep as a language/checker **only if** it makes at least one known failure class (`wake()` drift, skipped `Draining`, dropped `@linear` obligation, stale `attempt_id`, unhandled event, or broken `v1 → v2` upgrade) statically impossible or caught earlier at edit time **without** adding trusted glue or noticeably hurting ordinary edit cost. If plain TypeScript + the SQLite outbox runner delivers comparable protection and maintenance cost, keep the runner as a library.

---

## Experiment 2 — Matched `PayoutFlow` & Upgrade Torture Test (Evaluating Sugar & Bet 2)

Run once Experiment 1 settles the baseline-vs-flat-Bet-1 verdict — testing whether Bet 1’s `group`/`parallel` sugar or [Bet 2 (SyncFlow)](../04-designs/gamma-guide-bet2-syncflow.md) improves workflow maintainability on **identical observable traces**:

- **Matched trace contract:** Fail-fast cancellation when `Budget` fails while `Compliance` hangs; durable `Draining` before terminal `Cancelled`/`Rejected`; explicit `defer Approve` buffering during `Checking`; explicit benchmark bank key-retention (`>= 7d`) + `lookup(key)` contract; bounded retries (`<= 5`) into durable `NeedsReconciliation`.
- **Mandatory upgrade torture test:** Suspend on `v1::Checking` *after* `Budget` finishes (`Pass`), deploy `v2`, crash, then deliver `Compliance`’s old `v1` reply **twice** right around the **original** (non-reset!) 30s deadline — verifying partial child results, original deadline, deferred inbox, durable `Draining`, and pending `attempt_id`s all survive intact.

---

## Experiment 3 — Distributed Fenced Lease Client (Brooker Part I + Part II)

Multi-node fenced lease client under network partitions, clock skew, timeouts, `UncertainCrash`, and cancellation — testing **both** core liveness coverage and boundary timeout/error mapping.

*(Next implementation step: build the shared transactional-outbox SQLite runner and independent trace oracle for Experiment 1.)*
