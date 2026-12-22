# A timeout is a different path from losing the owner

16 December 2026

The code often groups `TimedOut` and `UncertainCrash` together. That makes it easy for a reader to carry a result across both paths. It also makes it easy for a future edit to separate them.

In a [regression](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-equation.test.mjs) a direct answer stores the receipt number. The timeout queues a lookup and saves a zero. A fresh owner recovering a dispatched request queues the same lookup but saves one. The same handler later adds the saved number. The timeout equation holds, and the second one fails on the same input.

The [replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/write-observer.mjs) closes the old store and runs recovery. It observes the generated decision, surviving command and new claim before supplying the read reply. A separate test covers an outright process kill. These examples use an independent recipient log and hypothetical replies.

Retrying the 66 original comparisons after an owner change gave 65 matching paths. One crate edit does something else on a crash. Sixty paths had a conditional proof, three had public differences and two task results remained unsupported. I kept a separate report, search budget and replayable script for each loss. Combining them in the printed sentence requires the same source state, direct reply, intermediate state and lookup reply.
