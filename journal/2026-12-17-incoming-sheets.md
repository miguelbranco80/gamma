# The sheet that disappeared at the input

17 December 2026

The saved sheet had four fields. The incoming sheet had none, as far
as the automatic decision model could tell. They have the same layout.
The difference is a predicate on the incoming sheet saying its revision
must be positive.

[Project those fields last](../compiler/src/refine/scalar/induction.rs)
so a wide alias cannot consume the slots of a plain field or a named
constructor that we could already check. Keep the parent predicate
separate from the primitive domain. Only a checked input, under the
constructor that selects it, can use the extra fact. If the model
cannot translate the predicate, it still has to consider more values.

That distinction mattered on another path. The first build also passed
the new fields to a [standalone launch check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/launch-intervals.test.mjs).
It tried to reason about the high end of a pair in isolation. A change
to the low end can invalidate the pair even when both numbers are
individually legal. I kept the narrower launch inventory there. Full
input validation has to preserve the relation between the two values.

The corrected build passed 94 Rust tests and 20 input and launch
checks. This changes which facts an automatic review can use. It
requires no changes to a Gamma program or its wire values.
