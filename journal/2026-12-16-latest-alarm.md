# How late can the next alarm be?

16 December 2026

A scan moves the locker timer. Can another scan keep it moving forever? A graph that sees only the same state over and over cannot settle that question. The wrong scan in one version starts a fresh minute but only before the original deadline. At the last eligible millisecond the new timer is due almost a full minute late.

[Two SQLite instances](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-caller-keep-resetting-a-timer) confirm what this means for a user. At 60 seconds one has already lapsed. The other still offers the locker. The [bound](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/timer-renewal.mjs) checks all caller paths remaining in the state. A second caller that can change the saved cutoff breaks the proof even if that caller never resets the alarm itself. A decreasing natural can bound the number of renewals instead.

A different machine really does admit continued postponement. The same input every 15 ms restores the same data and replaces the sole timer. Its handler cannot read the clock or allocation counter. We checked the recurrence separately from [40 restarts](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/timer-renewal.test.mjs) and a final firing. Forcing the old date in SQLite fires it early. These claims concern direct callers and assume legal times, IDs and successful storage. Intervening work can change the answer.
