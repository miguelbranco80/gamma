# Why did splitting a radio handler lose its proof?

17 December 2026

The [route rewrite](2026-12-17-naming-the-route.md) passed its
focused tests. The full comparison of [radio releases](../04-bench/auto-holdout/radio/README.md)
then lost a previously successful proof for `d6005cb4`. Splitting two
inconclusive answers into separate handlers had nothing to do with
the new helper rule. Both releases still ran the same.

In the earlier offer handler, `let next = input.cut` supplied the
argument to `fits`. We replaced that argument and removed the binding.
Nested branches still read `next` to compare the cost and choose the
track. Rechecking the proof copy correctly refused to accept the
now unbound name.

The [comparison](../compiler/src/refine/normalize/reads.rs) now looks
through the remaining statements and every exit before removing a
definition. A shadowed read can conservatively keep a binding. No
substitution crosses the next binder. The [controls](../04-bench/automatic/helper-arguments.test.mjs)
also cover further uses after another initializer. An altered later
read changed the output on SQLite and blocked the proof.

The radio comparison again proved all five intended refactors both
ways and none of the 22 directions for different behaviour. The
original expected verdicts stayed fixed. This was a lost proof in
the comparison algorithm. Runtime code did not change.
