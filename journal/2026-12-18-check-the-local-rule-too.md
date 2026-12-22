# Check both sides of a local task call

18 December 2026

Looking into a [missing line in a review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-local-reads.test.mjs) exposed a second issue. Payout checks 43 decision calculations. It also has five executable predicates. We were asking the compiler about remote operations, which left out the two rules on the call to the ledger. Strict verification correctly refused incomplete evidence but could never finish this example.

The [calculation query](../compiler/src/compat/guards.rs) now lists a task's local checks separately. The expected names, order and exchange must match the generated program. A reply can rely on the request having passed. A local subject has no timeout, outbox or delivery attempt. The release comparison and request inventories keep their original scope.

I ran `--require Evaluations` on [Payout V2](../04-bench/exp4-payments/payout-v2.gamma) and [the publisher](../04-bench/exp5-publish/publish.gamma). Both pass all five rules. In [two controls](../04-bench/automatic/guard-calculations.test.mjs) the predicate divides by the difference between the amount on the ledger and the amount at launch. Agreement now makes it throw. Each generated exchange reproduces the error. Each strict job stops with `E0831`. Testing for agreement before dividing repairs both cases.

This still leaves a useful question. Can the real task and Writer reach that exchange together? A typed example alone cannot answer it.
