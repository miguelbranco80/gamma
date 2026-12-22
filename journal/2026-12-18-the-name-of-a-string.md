# The name of a string

18 December 2026

The branch and assignment work made the ordinary plan keep an identifier for a computed string. I updated the Rooms control and missed six expectations in two other suites. GitHub reported both failures. They reproduced locally on the same five files.

The [Payout and Pi checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-transaction.test.mjs) now reconstruct the inputs of each append in the ordinary and event plans. The [size example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluation-text.test.mjs) still checks 128 real combinations and separately asks the scalar solver whether the result could equal its first argument. Both answers remain possible there.

The [scanner](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/record-conditions.test.mjs) made this distinction particularly clear. Two records have identical inputs and get different suffixes appended before comparison. The scalar model permits equality. A real run rejects the record. A second run with matching suffixes accepts it. Keeping the name of each intermediate result is useful as long as we remember which analysis knows what the name means.

For [simultaneous requests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/outgoing.test.mjs) I removed one projected field deliberately to keep the original test of incomplete evidence. All 36 tests in the affected suites passed locally.
