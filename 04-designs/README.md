# Designs & Prototypes (`04-designs/`)

Concrete architectural hypotheses, core calculi, and compiler/verifier prototypes.

- **[gamma-thesis.md](gamma-thesis.md)** — **Hypothesis v1 (pre-implementation):** The four-pillar stratified verified-machine core (`γ`), validated against all 13 systems (including Reliable State Machines) and 5 historical pillars in [02-studies/systems-and-languages.md](../02-studies/systems-and-languages.md), with explicit `γ0` vs. `γ1+` scoping and falsification criteria.
- **[gamma-guide-bet1-statechart.md](gamma-guide-bet1-statechart.md)** — **Candidate Guide — Bet 1 (Minimal Statecharts + P Discipline):** Complete Go-style guide using explicit non-blocking states, `group` superstates, `parallel` child regions, state-bound `after` timers, `defer`/`ignore`, and unified `emit`/`local`/`remote` external boundaries.
- **[gamma-guide-bet2-syncflow.md](gamma-guide-bet2-syncflow.md)** — **Candidate Guide — Bet 2 (Synchronous Direct Flow — Céu/Esterel Style):** Complete 1-to-1 mirror guide using straight-line `await`, lexical `par`/`race`/`watching`, immutable `loop`/`select`, explicitly named `checkpoint` frames, and the exact same `emit`/`local`/`remote` external boundaries and generated runner.
- **[gamma-guide.md](gamma-guide.md)** — **Initial Draft v0.1 (superseded by Bet 1 & Bet 2):** Earlier combined draft kept for history; exposed the conflict between explicit state handlers and blocking `await_signal` syntax.

---

## Side-by-side summary: Bet 1 vs. Bet 2

Both candidates share the **exact same** type system, `@linear` / `sealed` rules, `external` categories (`emit` / `local` / `remote`), `contract` block, crash-recovery semantics, derived `wake()`, and generated ~35-line TypeScript/Rust host runner. They differ **only** in how you express control flow:

| Dimension | Bet 1: Minimal Statecharts + P | Bet 2: Synchronous Direct Flow (Céu) |
| --- | --- | --- |
| **Mental model** | Pure `(State, Event) → (NextState, Commands)` | Straight-line reactions between `await` / `select` |
| **Linear workflows (`Reminder`, `PayoutFlow`)** | Clear, slightly more boilerplate carrying fields across states | **Shortest & cleanest** (`watching` + `race` + `par`) |
| **Reactive multiplexers (Pi `Writer`, Raft)** | **Cleanest** — overlapping events are first-class states | Requires `loop` + `select` (turns back into a state loop) |
| **Live `v1 → v2` upgrades** | **Trivial & transparent** — `match` over flat state enum | Harder — requires named `checkpoint`s + `@sublabel`s |
| **Compiler & Lean 4 soundness proof** | **Exact 1-to-1** (zero hidden control-flow lowering) | Harder (trail flattening + nested `par`/`race` proofs) |
| **Novelty profile** | Practical engineering synthesis (Go/Rust style) | Adds a genuinely open PL research problem (migrating live nested trail trees) |
| **Evolution path** | Build Bet 1 as `γ0` IR; add Bet 2 `flow` as `γ1` sugar later | Start directly with lowering compiler in `γ0` |
