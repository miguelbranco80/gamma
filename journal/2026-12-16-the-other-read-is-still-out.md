# The other read is still out

16 December 2026

A solver found a booking the restart tests had never interrupted. The trouble was the other print shop. It still had a request outstanding. Replaying a list of answers one at a time would give the worker the wrong state when its timer fired.

The [new schedule](../compiler/bin/model/recovery-timers.mjs) actually starts both reads. It lets one answer through and holds the other until selection. A second pump fires the alarm while the other read is still pending at its adapter. We check the durable claim, cancellation, timeout and body, and interrupt a separate process on either side of the simulated shop commit. The existing eleven interruptions keep their places.

We tried two changes at the [print desk](../04-bench/auto-holdout/dispatch/README.md). Change only the order on a receipt and the original tells the editor to check with the shop. A weaker handler announces a reservation. Withdraw while the receipt is in flight and a different edit reports withdrawal even though the simulated shop already recorded the booking. All three programs have consistent local rows on restart.

These are concrete ways for a consistent database to carry the wrong answer. The intended interpretation still comes from the editor. Several accepted offers before selection need another schedule.
