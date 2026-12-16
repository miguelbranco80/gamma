# Which of the two calls answered?

16 December 2026

The [earlier problem](../04-bench/payout-translation.md#where-a-shared-runtime-hides-mistakes) survived the store's checks. Even a correctly delivered answer could leave the author guessing which job to update. No amount of searching the old decisions can recover a distinction absent from the language.

In [Race](../04-bench/automatic/lanes/race.gamma), two reads return the same bare `Ready`. The declaration `lanes(left, right)` makes both roles explicit. The code sends to `Api.read.left` and handles `Api.read.left::Ready`. There is still one adapter. The saved route determines which handler runs, even when the first answer belongs to the second read.

With no claims, the explorer found seven snapshots. The [separate check](../04-bench/automatic/lanes/race.policy) covers both timeout orders, observes both winners and catches a swapped handler. It preserves all fifteen transitions in the ordinary model. The [SQLite tests](../04-bench/automatic/lanes/lanes.test.mjs) reverse the answers across reopening and corrupt the store's route check in isolation. The latter lets the wrong winner through.

A route names a fixed role. It gives no guarantee that the code passed the intended argument, or that a remote service treated two attempts as one. Two live attempts on the same lane still exceed the outbox model. Dynamic batching remains a separate question.
