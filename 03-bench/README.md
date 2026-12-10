# Maintainability Benchmark (`03-bench/`)

Rather than comparing languages and runtimes only in prose, `03-bench/` implements **one compact, demanding stateful problem** across contrasting stacks and subjects every implementation to the same maintainability stress tests.

## Candidate shared problem

A small **supervised, durable task runner** (~200–400 LOC of core logic) featuring:
1. Durable state surviving process crashes and restarts.
2. Human approval wait (long-lived suspension + host wakeup liveness).
3. Structured parent–child tasks (a parent cannot finish while an ordinary child is still live; cancellation propagates cleanly).
4. One **non-recoverable external side effect** (crashable between the external call and local persistence).
5. A live `v1 → v2` state-schema upgrade while tasks are suspended.

## Four maintainability stress tests

Every stack implementation under `03-bench/<stack>/` is evaluated against four concrete changes:
1. **Refactor:** Change internal state layout — how fast and reliably does the compiler, type checker, or prover confirm behavior is preserved?
2. **Cross-cutting requirement change:** Add a new invariant (e.g., *"never execute the external side effect after parent cancellation"*) — does the system force every affected call site to update, or silently compile a seam bug?
3. **Live upgrade & crash:** Suspend on `v1`, deploy `v2`, crash mid-transition, and recover.
4. **Sloppy-agent PR:** Ask a coding agent to bolt on a quick feature clumsily (smuggling a clock read, skipping cleanup, or weakening an edge case) — **what catches the regression before a human reviews the diff?**

*(No implementations yet — first study two contrasting systems deeply in [02-studies/](../02-studies/README.md) and sharpen the exact single property we care about most.)*
