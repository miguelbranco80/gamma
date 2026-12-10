# Designs & Prototypes (`04-designs/`)

Concrete architectural hypotheses, core calculi, and compiler/verifier prototypes.

- **[gamma-thesis.md](gamma-thesis.md)** — **Hypothesis v1 (pre-implementation):** The four-pillar stratified verified-machine core (`γ`), validated against all 12 systems and 5 historical pillars in [02-studies/systems-and-languages.md](../02-studies/systems-and-languages.md), with explicit `γ0` vs. `γ1+` scoping and falsification criteria.
- **[gamma-guide-bet1-statechart.md](gamma-guide-bet1-statechart.md)** — **Candidate Guide — Bet 1 (Minimal Statecharts + P Discipline):** Short Go-style guide using explicit non-blocking states, `group` superstates, `parallel` child regions, state-bound `after` timers, and `defer`/`ignore`.
- **[gamma-guide-bet2-syncflow.md](gamma-guide-bet2-syncflow.md)** — **Candidate Guide — Bet 2 (Synchronous Direct Flow — Céu/Esterel Style):** Short Go-style guide using straight-line `await`, lexical `par`/`race`/`watching`, and explicitly named `checkpoint` frames.
- **[gamma-guide.md](gamma-guide.md)** — **Initial Draft v0.1 (superseded by Bet 1 & Bet 2):** Earlier combined draft kept for history; exposed the conflict between explicit state handlers and blocking `await_signal` syntax.
