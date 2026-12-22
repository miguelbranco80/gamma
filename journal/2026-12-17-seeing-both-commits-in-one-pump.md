# What happened between the alarm and expiry?

17 December 2026

The [deadline comparison](2026-12-17-which-reading-starts-the-clock.md) could follow a queue entry straight into expiry. The [caller and alarm table](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-exactly-triggers-the-camera) still discarded this same example. It required a single commitment at the end of a worker pass. One change to the camera therefore had a proved alarm case without an example.

The observer now reads the committed state, views, pending command, inbox and timers immediately before SQLite claims the work. The ordinary worker keeps running. We check its actual timer retirement, the newly claimed request, zero adapter calls for that request and the next commit. The alarm example retains both the original observation and `afterPump`. The example can show “queued” first and “missed” when the pump returns. No synthetic delivery or scheduler choice is added.

We limit this to an isolated command on the final alarm with an uncomplicated expiry. We also changed the stored timeout while keeping the same result, changed the generation at claim, and moved the cutoff presented to the worker. All three controls prevented confirmation. The focused suite passed 57 tests. This closes the missing camera example. It leaves a pump with several overlapping expiries or a new write on expiry for a separate check.
