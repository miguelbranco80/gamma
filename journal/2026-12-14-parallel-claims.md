# When has a parallel pump finished?

In a [two-send regression](../runtime/tests/siblings.test.ts), the first transport rejected its promise. The second transport was waiting on a latch. The pump had already returned the error. Releasing the latch still changed a durable row from Dispatched to Settled. A caller using the end of the pump as a signal to close the database had no way to see the remaining work.

A second experiment used two invocations of the same method. The first transport changed its own attempt number to two and returned success. The second failed. The store correctly checked the supplied channel and generation. It settled attempt two. The runner had given the transport the very object it would use to address the reply.

The [runner](../runtime/src/runner.ts) now gives the transport a detached claim. It launches the sends together and waits for all their local outcomes before reporting the first failure in claim order. A healthy sibling still commits independently. A managed transport can time out or be interrupted on shutdown. A raw runner needs its own way to bound transport calls.

This only establishes when the local replies have finished. A timed-out remote request may still commit later. The bank lookup in the [payout task](../04-bench/exp4-payments/payout.gamma) remains necessary.
