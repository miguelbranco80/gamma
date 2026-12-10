# 2026-12-10 — Execution Models: Bet 1 (Statecharts + P) vs. Bet 2 (Synchronous Direct Flow)

Red-penning [04-designs/gamma-guide.md](../04-designs/gamma-guide.md) (Draft v0.1) surfaced an immediate design contradiction: the example mixed explicit state-machine handlers (`on WaitingApproval(w)`) with blocking calls (`await_signal`, `join_fail_fast`) inside the same handler, while leaving external boundaries and core types under-specified.

Stepping back to map the broader PL landscape ([02-studies/execution-models.md](../02-studies/execution-models.md)) showed that durable, verifiable control-plane languages have to balance **two distinct workloads** — linear workflows (`PayoutFlow`) and overlapping event multiplexers (Pi Durable `Writer`, `TaskScheduler`, Raft/leases) — against cancellation safety, live `v1 → v2` upgrades, and 1-to-1 formal verification.

Seven models collapse down to two genuinely clean, Go-minimal candidates for `γ0`:

1. **[Bet 1 — Minimal Statecharts + P Discipline](../04-designs/gamma-guide-bet1-statechart.md):** Pure non-blocking `(State, Event) → (NextState, Commands)` upgraded with `group` superstates (shared `Cancel` + exit cleanup), `parallel` child regions, state-bound `after` timers, and explicit `defer`/`ignore`. Zero hidden compiler-generated stack frames, trivial `v1 → v2` migrations, exact 1-to-1 TLA+/Lean transition relation, and natural expression of reactive protocols (`Writer`, `LeaseClient`).
2. **[Bet 2 — Synchronous Direct Flow (Céu / Esterel Style)](../04-designs/gamma-guide-bet2-syncflow.md):** Straight-line `await` with lexical `par`, `race`, `watching`, deterministic `finalize` cleanup, and explicitly named `checkpoint` frames. Noticeably tighter for linear workflows (`PayoutFlow`), at the cost of compiler flattening/causality complexity, sub-labeled `await` migration frames, and nested `loop { race { ... } }` awkwardness on event multiplexers like `Writer`.

**Current leaning:** Bet 1 as the zero-magic core for `γ0`, keeping Bet 2’s `flow` syntax available later (`γ1`) as pure compiler sugar lowering straight into Bet 1’s exact state IR if real benchmarks show workflow verbosity hurts. Next step is reviewing both guides side-by-side and locking the choice before specifying `γ0`’s core calculus in Lean 4.
