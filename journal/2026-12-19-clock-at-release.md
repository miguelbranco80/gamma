# Can ninety seconds pass between two calls to the same handler?

19 December 2026

Seven programs produced 29 successful transaction samples, six beyond the initial budget and three mysteries. Two [bike transfer](../04-bench/exp12-transfer/original.gamma) histories required an offer made at the start of a transaction to expire during that very transaction. A deferred scan sees the same clock. A later scan can arrive 90 seconds later.

We gave the existing [path separator](../compiler/bin/core/separate.mjs) one more observation, the time of the last decision. Only a replay must see that time again. The solver proposed separating offers by whether their deadline exceeds the last sample. We checked each implication, recomputed which projected rows admit a shared sample and reran the graph comparison with TLC. All caller choices survived. Two impossible replay histories disappeared. [Reversing the guard](../04-bench/automatic/core-defer.test.mjs) made SQLite record an immediate expiry.

The [equipment desk](../04-bench/automatic/headsets/desk.gamma) needed no clock argument. A return needs spare capacity. The shortest abstract path started at full stock and skipped the loan. The same algorithm found a predicate comparing stock to availability. Its new path started with a loan and matched a real deferred close during the return.

The larger budget brought in all six remaining samples, giving 36 matched groups and their corresponding rollbacks. This measures these chosen groups only. The field recall loop still needs several releases in one history.

A different solver witness also exposed a weak point in our [Payout mutation test](../04-bench/automatic/core-payout.test.mjs). The sixth instruction was visible but its state had already changed by the end. The assertion now reads the counter at the sixth publication itself.

Across 72 primary programs all 1,934 scalar questions kept their identities. Payout gained one more reachable example of repeated cancellation. The [linked sweep](../04-bench/automatic/core-sweep.mjs) matched 247 histories and 683 observed decisions. Temporal answers stayed at 36 holds and 60 counterexamples, although TLC chose several different loops.
