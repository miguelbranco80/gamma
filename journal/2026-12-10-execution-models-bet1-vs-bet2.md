# 2026-12-10 — Execution Models: Bet 1 (Statecharts + P) vs. Bet 2 (Synchronous Direct Flow)

Red-penning [04-designs/gamma-guide.md](../04-designs/gamma-guide.md) (Draft v0.1) surfaced two structural gaps:
1. **Execution-model clash:** Draft v0.1 mixed explicit state-machine handlers (`on WaitingApproval(w)`) with blocking calls (`await_signal`, `join_fail_fast`) inside the same handler.
2. **External side-effect gap:** Earlier drafts only modeled non-recoverable remote APIs (`Bank.payout` with `UncertainCrash`), leaving ordinary side effects like `console.log`, structured metrics, and same-database SQL writes (`INSERT`/`UPDATE`) unclear — and risking keyword creep if patched one-by-one.

### Two simplifications that unified both candidates

1. **One `external` boundary with three physical categories:** Every outside interaction — from `console.log` to Postgres to Stripe — lives inside one `external` block with three kinds:
   - `emit`: fire-and-forget observability (`console.log`, metrics) running *after* commit, returning nothing so determinism stays intact.
   - `local`: transactional DB writes running inside the **same** Postgres/SQLite transaction as the machine’s state commit (atomic, zero `UncertainCrash`).
   - `remote` (optional `readonly`): cross-network async calls running *after* commit whose replies return as `Event`s, forcing `timeout` + `TimedOut` (plus `UncertainCrash` unless `readonly`).
2. **Pure immutable values everywhere (zero `mut`):** Fixing an early contradiction in Bet 2’s `Writer` example by replacing `let mut` across `race` trails with pure state-carrying `loop (...)` + Go-style `select`.

### The two complete Go-style candidates

- **[Bet 1 — Minimal Statecharts + P Discipline](../04-designs/gamma-guide-bet1-statechart.md):** Non-blocking `(State, Event) → (NextState, Commands)` plus `group` superstates, `parallel` child regions, state-bound `after` timers, and explicit `defer`/`ignore`. Zero hidden compiler-generated stack frames, trivial `v1 → v2` migrations, exact 1-to-1 TLA+/Lean transition relation, and natural expression of overlapping event multiplexers (`Writer`, `LeaseClient`).
- **[Bet 2 — Synchronous Direct Flow (Céu / Esterel Style)](../04-designs/gamma-guide-bet2-syncflow.md):** Straight-line `await` with lexical `par`, `race`, `watching`, deterministic `finalize` cleanup, immutable `loop`/`select`, and explicitly named `checkpoint` frames lowering to the **exact same** generated runner and host adapter as Bet 1.

### Honest novelty check

Neither Bet 1 nor Bet 2 invents a brand-new standalone PL primitive (their lineages are Harel 1987, Esterel 1984, Céu 2013, AWS P 2013, Erlang `gen_statem`, OCaml `.mli`, and Austral). The genuine engineering gap is **unifying crash physics, `@linear` obligation discharge, `v1 → v2` live upgrades, derived `wake()`, and zero-glue host runner generation** in one small compiler. On the research side, two genuinely open problems stand out: (a) Lean-verified compilation and `wake()` completeness against an adversarial POSIX/network host, and (b) versioned live migration of nested synchronous `par`/`race` trail trees in Bet 2.

**Current leaning:** Bet 1 as the zero-magic core for `γ0`, keeping Bet 2’s `flow` syntax available in `γ1` as compiler sugar lowering into Bet 1’s exact state IR.
