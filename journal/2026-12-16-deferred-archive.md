# The empty space needed by an alarm

16 December 2026

While looking for two different delivery orders with the same immediate answer, we found a case in which the compiler and TLC succeeded and the review stopped before checking execution. The graph reader required exactly the old three-line configuration. Deferring a timer introduces an extra invariant because a firing has to fit without waiting for a cooperative caller.

We kept the strict comparison. [The reader](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/control-archive.mjs) derives which states can defer their own timers from the generated actions. It requires matching declarations, configuration lines, queue limits and the capacity condition over exactly those states. It also checks each stored queue. The [new controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/deferred-review.test.mjs) remove an invariant, change a limit, alter a saved queue and make the executable consume a deferred firing. All four changes fail at the expected checks.

With two caller inputs and two firings of a timer with the same name the correct model has 64 snapshots and 95 labelled edges. The review matched 308 sampled decisions. The existing examples with a freshly rearmed timer and differently named timers also completed. A possible third queued firing still blocks a clean result. This preserves the original model bound. The actual store can hold more.
