# When the field tests agree

16 December 2026

Pickup compares the evidence returned by the locker with a saved assignment. One author tested the slip first and then checked the assignment a field at a time. The first comparison asked for review. A simple rewrite that dropped one of those fields really could admit evidence from another lease. This is exactly the distinction I want a machine to make without asking someone to write two policies.

[The new comparison](../compiler/src/refine/normalize/predicates.rs) accepts selected record equalities and chains of comparisons on validated fields. For inequality it needs at least one differing field. It also handles some extracted predicates and local copies. It requires evidence that every argument passes validation even when the rewritten expression no longer needs its value.

In [a library example](../04-bench/automatic/refine-cases.test.mjs), reordering tests can expose a division by zero that used to be skipped. Those expressions stay outside this rule. The test checks the generated behavior of the two versions.

Six of the eight [field refactors](../04-bench/auto-holdout/field/README.md) now have proofs in each direction. All 22 observable changes still fail to prove in both directions. The final two involve arithmetic under a particular branch of a match.
