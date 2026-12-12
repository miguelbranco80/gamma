# 2026-12-12 — Experiment 2 (`PayoutFlow`) & an Honest Flat-Bet-1 Verdict

## What we built

Experiment 1 (`exp1-scheduler`) only exercised a single linear handle, one external call at a time, and no expression type-checking or module boundaries. To test whether `.gamma` actually works as a general-purpose verification-oriented core (pure `fn` + capability firewalls + refinements + concurrent stateful control), we implemented the missing Layer 1 + Layer 2 language features in `compiler/` and `@gamma/runtime` (`edcade9`, `39ec1f3`) and built [04-bench/exp2-payout/](../04-bench/exp2-payout/README.md):

- **Pure library module (`approval.gamma`, 23 lines, no `machine`):** `sealed type ApprovalToken` + `fn verify(...) -> Result<ApprovalToken, String>`, imported via `use "./approval.gamma"`.
- **`payout.gamma` (433 lines) vs. exhaustive `ts-baseline/payout-flow.ts` (590 lines):** `type Amount = Int where self > 0`, `fn upgrade_payment`, parallel `Checking`/`Draining` with two `Option<linear>` handles, live `v1 -> v2` upgrade, bounded retries (`<= 5`), and 6-day `safe_until` cutoff inside the 7-day bank key window.
- **16/16 passing tests** (59/59 workspace-wide): Torture Tests A, A2, B, fail-fast parallel cancel, 4 TS-vs-Gamma parity runs, language mutants `P1`–`P5`, clean TLC (`269` generated / `64` distinct states, 2 invariants + 4 temporal liveness properties), TLC mutants `PT1`–`PT3`, 4 real SQLite trace validations (`B_impl <= B_spec`), and SQLite adapter mutant `PTV1`.

## What worked — and what hurt

1. **The two-layer language caught real bugs that strict TypeScript missed.**
   - `P1` (`E0503`): forging `ApprovalToken` across modules is rejected statically, while plain TS interfaces allow it.
   - `P2` / `P3` (`E0110`, `E0109` + `RefinementError`): invalid expressions and `<= 0` amounts fail in `gamma check` (`~1ms`) and roll back at `create()` before SQLite commits.
   - `P4` (`E0204`): forgetting to drain hanging `Compliance` when `Budget` fails compiles silently in strict `tsc` + `assertNever` and fails in `~1ms` in `gamma check`.
   - `PT1`–`PT3` + `PTV1`: TLC caught retry-cutoff removal, approval bypass, draining livelock, and a real SQLite adapter dropping `cancel_compliance` — all from one `.gamma` source.
   - Building Experiment 2 also exposed a real runtime bug before tests even ran: `runner.ts` was executing claimed outbox sends sequentially instead of via `Promise.all`, which would have head-of-line blocked fail-fast `Checking`.

2. **Flat Bet 1 got ugly under two concurrent checks.**
   - Holding `budget: Option<BudgetCheckHandle>` and `compliance: Option<ComplianceCheckHandle>` flat inside `Checking` and `Draining` took **~185 lines of repetitive nested 2x2 `match` trees** (`payout.gamma` lines 137–320). With three concurrent checks, manual destructuring would blow up to 8 branches per timeout/cancel handler.
   - This is the exact empirical evidence Experiment 2 was designed to collect: flat Bet 1's semantics, runtime, and TLC target are solid, **and** parallel fan-out/cancel (`Checking`/`Draining`) is now a concrete, measurable target for evaluating `parallel { ... }` sugar or a Bet 2 (`SyncFlow`) frontend compiling down to the same flat IR.
