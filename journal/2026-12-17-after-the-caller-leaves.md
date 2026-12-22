# What if the caller does nothing more?

17 December 2026

The short report said that `Idle` could need a caller and named `Begin`. That was accurate, but it gave no answer about the effect of that call. Every successful `Begin` in this example enters `Busy`. When `Elapsed` fires and commits next, every route enters `Done`. In the guarded SQLite replay it took one simulated second.

The [warehouse example](../04-bench/auto-holdout/fresh/warehouse/app.gamma) makes a useful distinction. Some counts leave the program in `Open`. The sampled one entered `Matching`. From there the timer leads to `Review` if it commits next. A different caller can intervene. The [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/timer-exits.mjs) retains the original exit and follows the timers separately in the same database.

An independent run of a [two-alarm locker](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/timer-exits.test.mjs) delayed the first firing by 150 ms. That moved the second deadline by 150 ms too. This is why a path through state names can be fixed while the time to finish varies. A single alternative destination in a later handler removed the conclusion. Making the host report a wake one millisecond too early disagreed with the saved alarm.

These facts are available without stating what the idle state is supposed to mean. Whether leaving it violates a requirement is a different question.
