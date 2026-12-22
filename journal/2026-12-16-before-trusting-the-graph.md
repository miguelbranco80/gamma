# Before trusting the graph

16 December 2026

After the [job status mistake](2026-12-16-one-none-too-many.md), adding a theorem about paths in the graph would have missed the point. We needed a challenger on the execution side.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/crosscheck.mjs) generates ordinary inputs and runs compiled decisions. It keeps the possible paths in the *actual* TLC export. Each real event, destination, request and queue update must still fit at least one path. It evaluates the reported payment fields separately. A difference must replay without the sampling probe.

I fed it the archived wrong graph. On input seven it showed `Some(None)` followed by `Submit` and a missing `Log.add`. All 24 inputs fit the corrected graph. Another [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/crosscheck.test.mjs) changes the payment ID while leaving all the state tags alone.

Breadth first, 6,000 inputs covered just three steps into the larger payout. Giving a new model snapshot priority over another value in a familiar one reached 17. The [corpus run](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-model-follow-the-real-program) compared 89,093 decisions before checking 76 graph theorems. Fourteen programs ran into the sample budget. Finding no difference is evidence about those samples. There is no proof of the translation here.
