# 2026-12-11 — Design Review Catches & Sharpening Experiment 1

An external read-only review of commit `644d415` caught five concrete flaws in our pre-implementation drafts before we wrote any compiler or runner code:

1. **Lost pending work & missing `attempt_id` correlation:** Our shared runner committed `nextState` in SQL and dispatched `remoteCalls` from an in-memory array — losing dispatch intents on a crash right after `COMMIT`. And `Writer` lacked a `batch_id` / `attempt_id`, allowing a late completion from Batch A to settle Batch B.
   - *Fix:* Persist command intents and monotonic `attempt_id`s in a **durable outbox inside the same SQL transaction** as `commitState`, reject stale/duplicate replies by `attempt_id`, and derive `wake()` (`RunnableNow | DueAt(Instant) | Blocked`) directly from persisted state, outbox, deferred inbox, and timers.
2. **Premature terminal cancellation & upgrade-envelope gaps:** Entering terminal `Cancelled` before asynchronous child draining completed violated our own `no_terminal_with_live_children` invariant on crash. Exhaustive enum `migrate` alone also didn't specify preserving partial child results, original (non-reset) deadlines, deferred signals, or active `attempt_id`s.
   - *Fix:* Added an explicit durable **`Draining`** state before terminal transitions and codified the review’s upgrade torture test (*upgrade after one child finishes, crash, deliver the second child’s old reply twice around the original timeout*).
3. **Mismatched Bet 1 vs. Bet 2 behavior:** Bet 1 failed fast when `Budget` failed while `Compliance` hung and buffered early `Approve` via `defer`; Bet 2 waited for both children (hitting the 30s timeout) and left early approvals unspecified.
   - *Fix:* Aligned both guides to identical observable traces before judging Bet 2’s ergonomics.
4. **Unprovable liveness & inaccurate Stripe sketch:** `eventual_settlement` did not follow when assumptions allowed permanent bank timeouts, and real Stripe v1 retrieves by `payout_id` and prunes idempotency keys rather than supporting `lookupByKey`.
   - *Fix:* Replaced Stripe with an explicit benchmark bank contract (`>= 7d` key retention + `lookupByClientKey`) and added bounded retries (`<= 5`) into a durable `NeedsReconciliation` state so `eventual_settlement` actually follows from `A1` + timer progress.
5. **Closest comparator, Brooker accuracy, and shared-IR blind spot:** Added **Reliable State Machines** (Mukherjee & Burckhardt, ECOOP 2019 / P#) to [02-studies/systems-and-languages.md](../02-studies/systems-and-languages.md), corrected the overstated Brooker Part II summary in [03-designs/gamma-thesis.md](../03-designs/gamma-thesis.md), and required independent trace oracles plus SQLite-adapter mutations in [04-bench/README.md](../04-bench/README.md).

**Next step:** Start Experiment 1 in `04-bench/` — run a handwritten TypeScript reducer against a minimal **flat** Bet 1 checker on the exact same transactional-outbox SQLite runner for Pi’s three `wake()` regressions, letting empirical evidence decide whether Bet 1 earns its keep over a library before adding `group`/`parallel` or SyncFlow.

---

### Follow-up technical review (on commit `8c76dd4`)

A second read-only review caught four more sharp technical details, now patched across Bet 1, Bet 2, and `04-bench/README.md`:

1. **Outbox attempt retirement & crash recovery (core runtime spec):** `dispatch()` checked `AttemptId` freshness without retiring the attempt or consuming inbound `eventId` in the same transaction, leaving duplicate-delivery holes, and `pumpOutbox()` left abandoned `Dispatched` recovery unwritten. Fixed with an explicit `Pending → Dispatched(bootId, leaseUntil) → Settled | Cancelled` lifecycle inside one atomic transaction + explicit `readonly → Pending` / non-`readonly → UncertainCrash` recovery.
2. **Post-outage double payout past key retention (outbox spec + example):** Bounding retries by count (`<= 5`) did not prevent an 8-day outage past the bank’s 7-day retention window from turning `NotFound` into a second payout. Added an absolute `safe_until` (`< 7d`) dispatch expiry enforced by both `RetryWait` and the outbox drainer (`Expired → NeedsReconciliation`).
3. **`Writer` timeout receipt bug (example bug illustrating `@linear`’s scope):** Failing all `f.in_flight` parts on `TimedOut`/`UncertainCrash` ignored already-recorded `f.receipts` even though `@linear` passed — clarifying that `@linear` enforces *obligation completeness* (no dropped handles) while contracts/tests enforce *settlement outcome correctness*.
4. **Fair benchmark controls (`04-bench/`):** Gave `ts-baseline` idiomatic exhaustive `switch` (`never`) and exhaustive migrations so runner and standard-TS wins aren't credited to a checker, focusing the deciding edit squarely on whether static `@linear` checking catches a dropped child/write obligation earlier at comparable edit cost.

### Third review (test-double execution on `4d22e8c`)

Running the printed TypeScript runner with test doubles reproduced three final runner-level bugs, now fixed across Bet 1, Bet 2, and `04-bench/README.md`:
1. **`create()` dropped initial `timers` & `defer` replay was unspecified:** Unified `create()` and `dispatch()` on one `persistTransition` helper so initial deadlines commit atomically, and added explicit `deferred_inbox` buffering + FIFO replay on state change (`enter`).
2. **Paused-worker TOCTOU on `safe_until`:** Resampled fresh `host.nowMs()` immediately before `execSend()`, forwarded `expiresAtMs: item.safeUntil` to the provider, and added explicit `A4_bounded_dispatch_delay` (provider expiry or `< 24h` transit bound).
3. **ABA race on reclaimed `readonly` lookups:** Added monotonic `claimGen` incremented on every claim and fenced on `retireAttempt(tx, id, attemptId, claimGen)` so a late `NotFound` from Worker 1 cannot retire Worker 2’s active claim and drop `Found`.
