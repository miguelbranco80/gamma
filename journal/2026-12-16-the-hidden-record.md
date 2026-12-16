# A change in a saved record

16 December 2026

The [filing experiment](../scripts/refine-migration.test.mjs) starts with a counter between zero and 100,000. A migration adds one and subtracts it again. The old check refused the calculation. Removing the upper bound on an integer explains why a general cancellation rule would be wrong. The first addition can overflow even though the mathematical answer fits.

The [new check](../compiler/src/refine/scalar/migration.rs) asks whether the old input domain has any members, then whether a single valid record could fail or change. Two edits left every sampled upgrade looking fine. The first replaced the filing ID when twice the counter was 24,690. The second divided zero by the counter minus 12,345. Both led to replay on a typed old record with counter 12,345.

The first replay had a counter of zero in the context. That program always saves the same counter in both places on creation. The generated record demonstrated what the migration would do, but this particular combination could never arise.

We separately created a real filing at 12,345, closed the database and upgraded it. The pending view concealed the changed ID until settlement. For the division error SQLite rolled back, preserving the original record at version one.
