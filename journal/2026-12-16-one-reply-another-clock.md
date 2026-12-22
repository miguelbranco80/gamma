# One reply replaces the timer and cancels the other request

16 December 2026

The [caption service](../04-bench/auto-holdout/field/subtitle/app.gamma) dispatches two reads. Edit s05 replaces stay with enter on the English answer. The previous caller check found no reset. There is no caller in the failing part of this schedule.

We started both requests at 4,000 ms. English arrived at 11,999. SQLite cancelled the original alarm, scheduled a replacement for 23,999 and cancelled the French request after it reached the adapter. The [independent runner](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/timer-paths.test.mjs) supplied both valid answers before timeout. The original queued publication. The edit eventually reached Held.

The [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/timer-paths.mjs) follows possible paths back to the same timed state. A control initially fooled it. Two different states used an event called Elapsed. Excluding every handler with that name removed a path that could extend the date. The check now keeps the other state's firing. In the control, the predicted limit was 59 ms and SQLite reached 62.

The [independent matrix](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/timer-path-matrix.mjs) exercised 32 variants and reached every reported date limit. This can explain an unexpectedly late alarm. A deliberate retry may need exactly that behavior.
