# One integer disagrees

18 December 2026

Both arms of a conditional can be present, in order, with the right destinations. One character in the solver translation can still reverse one decision.

We changed `>` to `>=` in disposable solver plans. The old proof and its selected SQLite examples both passed for thresholds zero and 7,123,123,123,123. At equality the executable stored zero while the altered formula predicted one. Five other changes already upset existing checks. We found no matching error in the release compiler.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#could-a-test-be-wrong-by-one) reads operators and names from typed syntax. It reconstructs each route on its own input domain. It treats the solver's restrictions on inputs as things to check. Assuming them would let the faulty translation hide a counterexample. The [controls](../04-bench/automatic/guard-source.test.mjs) also distinguish the 30 unequal pairs of integer comparators, accept equivalent rewrites and catch an order comparison missing the number of packs.

Across 61 checked-in machines and tasks, the standard plan contained 106 handlers with multiple exits. We compared 58. Across the [historical inputs](../04-bench/auto-holdout/README.md), 189 of 191 programs produced a plan and 249 of 540 branching handlers passed this comparison. Two programs failed static checks. Counts include repeated versions. The unsupported cases matter. Several programs put their decision inside a pure helper. Others distinguish variants. Checking exit choice still leaves the expressions for the new state and requests to trust or test separately.
