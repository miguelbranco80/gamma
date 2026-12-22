# Recorded without a request

18 December 2026

The build farm can report Recorded even when no command leaves the state machine. When the busy count matches the caller's request, it looks reasonable to skip setting the pool size. In the [independent controller](../04-bench/automatic/worker-pool/key/README.md), the actual setting can still be 42. The number of busy workers and the configured target are different observations.

Our first replay required a pending command. That was useful for claims about an amount and ruled out the very example needed to see a missing write. We kept that requirement for the original quantity. [Additional histories](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-observations.mjs) can now stop with one settled read, an empty queue and a handled reply. The reviewer sees the actual destination. An ignored reply, live claim, failed decision or invented queue invalidates the evidence.

The [new controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/worker-pool/key/inference.test.mjs) move the exception to 511 and then block that input. Only the first gets an example. The [end-to-end test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/worker-pool/key/brief.test.mjs) covers all seven standalone programs. All five known mistakes have examples in the correction evidence itself. The comparison keeps the earlier blind scores.
