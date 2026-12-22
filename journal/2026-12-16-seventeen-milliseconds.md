# Seventeen milliseconds late

16 December 2026

The [appointment](../04-bench/exp6-first-use/appointments/main.gamma) refuses check-in at or after the saved deadline. Replace `>=` with `>` and delivery order matters at the deadline. Replace it with `==` and the same test of both orders at exactly three seconds passes. One millisecond later the caller can still get in.

We tried seven edits. Testing at the tie found three order differences. Looking on either side and asking for another time that reaches an unseen branch found five. One case needed a caller exactly 17 milliseconds late. A [separate SQLite runner](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/timer-boundaries.test.mjs) checked both orders. With the previous release available, the paired search also found the changed public answer at 3,017 ms.

The other two edits made admission end too soon. They never let a late caller beat the alarm. Only knowing what the code used to do, or what the owner wants, tells us why this matters.

The [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/timer-boundaries.mjs) can exclude next states for an entire interval. Only a committing step gets an outcome. A division by zero at the tie, a hidden change behind the same view and a changed value within the same state are three separate controls.
