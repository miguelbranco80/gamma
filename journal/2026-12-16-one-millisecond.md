# One millisecond after zero

16 December 2026

The scheduler accepted an optional duration and computed an absolute cutoff. The [expression proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-this-expression-fail) left that addition open. Every generated search started at time zero. Adding a valid duration to zero always fit. Asking for a longer search could never help.

We let the [solver](../compiler/bin/model/source-prefix.mjs) choose a starting instant, keeping the same bound on elapsed time. It proposed one millisecond and the largest legal duration. The generated decision and a fresh SQLite runner both failed on initialization. A second example requires a particular large timestamp followed by a timer three seconds later.

I chose a conservative application rule. If the absolute cutoff cannot be represented, the [scheduler](../04-bench/exp1-scheduler/scheduler.gamma) records a terminal timeout with a reason and starts no child. The handwritten baseline checks the sum independently. A malformed duration still gets a client error. The [tests](../04-bench/exp1-scheduler/tests/parity.test.ts) keep the last representable case working. Removing the guard turns review red.

Three increments remain open. The caller can request another try before the same cutoff. A bound on elapsed time alone does not bound the number of calls.
