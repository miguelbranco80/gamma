# When both reply rules matter

16 December 2026

In a [card lookup](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/admitted-replies.test.mjs) the value `Pending` tells a customer to wait. One reply supplies the final label directly. Another supplies a card with a label and an owner. A label guard on just one reply leaves a real collision on the other. Checking the owner also misses it. Each case reproduced in a guarded SQLite history.

The [additional proof](../compiler/bin/model/admitted-replies.mjs) starts where the [store](../runtime/src/sqlite-store.ts) admits the actual remote reply. Only the corresponding handler may assume that the incoming value, immutable context and some request passed the executable rules. Keep the request arbitrary. Sharing unrelated assumptions across replies could hide a real execution. The ordinary graph still ignores owner rules.

Across 16 pairs of predicates, the generated public API admitted 104 responses and refused 24. Only one combination kept pending text out of every accepted final result. The solver identified it, and the CLI required a guarded history reaching completion before printing the conclusion.

This avoids a separate theorem about the same reply rule. A permanent refusal can leave the customer waiting, so rejecting every reply earns no completion distinction.
