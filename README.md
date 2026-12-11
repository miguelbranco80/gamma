# `gamma` ($\gamma$)

A long-lived CS, programming-languages, and systems-engineering lab by [Miguel Branco](https://github.com/miguelbranco80).

Named after the **Euler–Mascheroni constant** ($\gamma \approx 0.5772156649\ldots$) — a foundational constant linking discrete harmonic sums and continuous logarithms whose irrationality remains an open question nearly three centuries after Euler introduced it.

## Guiding question

> When AI coding agents make writing code cheap, what language primitives, module boundaries, effect rules, failure models, and verification mechanisms keep a software artifact genuinely maintainable over time — resisting entropy across refactors, feature additions, live upgrades, and sloppy changes?

This repository is a place to rebuild deep first-principles fluency in math, logic, type systems, concurrency, and distributed systems — studying how very different languages and runtimes tackle software longevity before deciding whether to extend an existing ecosystem or design a small verification-oriented core of our own.

## Layout

```text
gamma/
├── README.md           # Overview and repository map (kept short)
├── AGENTS.md           # Rules for coding agents maintaining this repository
├── ISSUES.md           # Open compiler, language, verification, and runtime gaps
├── journal/            # Short dated notes capturing shifts in thinking and findings
├── examples/           # Full host-application integrations (HTTP + SQLite + pump + crash recovery)
├── 01-foundations/     # Hand-worked math, logic, type theory, papers, and Lean 4 exercises
├── 02-studies/         # Comparative studies and hands-on probes of languages & systems
├── 03-bench/           # Shared benchmark problem + maintainability stress tests across stacks
└── 04-designs/         # Small core calculus, extension-layer, or language prototypes
```

## Where to start

- **Full host-app integration (verified):** [examples/scheduler/](examples/scheduler/README.md) — standalone Node 24 HTTP service + `wake()`-driven background pump + separate HTTP child worker + real SQLite WAL persistence + TLC verification + 3/3 integration tests including real OS `SIGKILL` (`kill -9`) mid-flight crash recovery with zero duplicate execution.
- **Runnable Experiment 1 (verified):** [03-bench/exp1-scheduler/](03-bench/exp1-scheduler/README.md) — shared `node:sqlite` (`WAL`, `synchronous=FULL`) transactional-outbox runner + independent oracle + exhaustive TS baseline vs. zero-crate Rust flat Bet 1 compiler (`gamma-bet1`) with single-source TLA+ export + TLC + runtime SQLite trace validation (`B_impl ⊆ B_spec`), 36/36 tests passing (29 core + 7 TLC/trace-validation).
- **Open issues & known gaps:** [ISSUES.md](ISSUES.md) — live checklist of missing type-checker, language, verification, and host-integration pieces.
- **Current design thesis & candidate guides:** [04-designs/gamma-thesis.md](04-designs/gamma-thesis.md) · [Bet 1: Statecharts + P](04-designs/gamma-guide-bet1-statechart.md) · [Bet 2: Synchronous Direct Flow](04-designs/gamma-guide-bet2-syncflow.md) — our falsifiable four-pillar hypothesis plus two trace-matched Go-style execution-model candidates.
- **Studies & references:** [02-studies/systems-and-languages.md](02-studies/systems-and-languages.md) (13 active systems incl. Reliable State Machines + 5 historical pillars) · [02-studies/execution-models.md](02-studies/execution-models.md) (7 control-flow models from Statecharts and Céu to algebraic effects and choreographies).
- **Journal:** [journal/2026-12-10-starting-point.md](journal/2026-12-10-starting-point.md) · [journal/2026-12-10-the-fusion-question.md](journal/2026-12-10-the-fusion-question.md) · [journal/2026-12-10-execution-models-bet1-vs-bet2.md](journal/2026-12-10-execution-models-bet1-vs-bet2.md) · [journal/2026-12-11-design-review-bugs-and-experiment-1.md](journal/2026-12-11-design-review-bugs-and-experiment-1.md) · [journal/2026-12-11-experiment-1-first-real-results.md](journal/2026-12-11-experiment-1-first-real-results.md) · [journal/2026-12-11-option-a-tla-and-scheduler-app.md](journal/2026-12-11-option-a-tla-and-scheduler-app.md).
- **Benchmark overview:** [03-bench/README.md](03-bench/README.md) — shared SQLite runner protocol, Experiment 1–3 gates, and torture tests.
