# A named test should not need a second specification

16 December 2026

I would rather read `valid_order(order)` than check a conjunction in my head every time. The first [depot comparison](../04-bench/auto-holdout/supply/README.md#can-we-name-these-tests) could not prove that edit. It could not prove the dock helper either. In both cases the author did something ordinary and the checker lost information.

The count had already crossed a validator. Keeping its numeric type until the helper call lets us see that the same type of input cannot fail a second validation. For an order we can push the negation through both comparisons, preserving equality when reversing a strict comparison. Reordering the tests is safe only once we know they all succeed as computations. An eager argument might fail even if the helper ignores it.

All five frozen refactors now have proofs both ways. The 22 genuine changes still lack equivalence proofs both ways. The [separate matrix](../04-bench/automatic/refine-guard-matrix.mjs) checked 288 formula pairs on 10,368 pairs of generated decisions. The twelve agreeing pairs earned proofs. All 276 others had observed differences and no proof. Separate tests use boundary values, shadowed fields and an unused argument that can fail.

This preserves the decisions of a fresh instance. If an earlier program let an invalid order through, giving the test a name can preserve that bug perfectly.
