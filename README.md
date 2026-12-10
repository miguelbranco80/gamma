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
├── journal/            # Short dated notes capturing shifts in thinking and findings
├── 01-foundations/     # Hand-worked math, logic, type theory, papers, and Lean 4 exercises
├── 02-studies/         # Comparative studies and hands-on probes of languages & systems
├── 03-bench/           # Shared benchmark problem + maintainability stress tests across stacks
└── 04-designs/         # Small core calculus, extension-layer, or language prototypes (later)
```

## Where to start

- **Current design thesis & User’s Guide (`v0.1` draft):** [04-designs/gamma-thesis.md](04-designs/gamma-thesis.md) · [04-designs/gamma-guide.md](04-designs/gamma-guide.md) — our falsifiable four-pillar hypothesis plus a concrete syntax, host-integration, and CLI walkthrough written before implementation.
- **Systems & languages comparison:** [02-studies/systems-and-languages.md](02-studies/systems-and-languages.md) — comparative table and concrete code examples across Erlang/OTP, Rust (+ Verus/Aeneas), OCaml/OxCaml, Lean 4 (+ Veil), Koka, Unison, Temporal/Restate, Pi Durable, F\*/Dafny, TLA+/Quint, ETAS, and Nulang.
- **Journal:** [journal/2026-12-10-starting-point.md](journal/2026-12-10-starting-point.md) · [journal/2026-12-10-the-fusion-question.md](journal/2026-12-10-the-fusion-question.md).
- **Benchmark design:** [03-bench/README.md](03-bench/README.md) — the shared durable/concurrent task problem and four maintainability stress tests.
