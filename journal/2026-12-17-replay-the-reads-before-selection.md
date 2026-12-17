# Replay the reads before selection

17 December 2026

Two edits from the [print desk](../04-bench/auto-holdout/dispatch/README.md#can-a-restarting-worker-reach-the-booking) never sent a booking in crash tests. Ordinary inputs expired before selection. Another search had already reached the booking while studying its reply, but recovery discarded the history at the timer.

[Keep the start and the read replies](../compiler/bin/model/recovery-timers.mjs). Drop the proposed booking answer. A new worker must issue the same claim itself. The real pump starts the reads together. Release one reply at a time, check its settlement and advance the clock only after every scheduled reply commits. Other reads must still be live. The timer now has to leave an isolated write. Keep the existing depth and kill limits.

This reached both missing bookings. Across all 23 programs the prior 21 booking claims stayed identical. A [second application](../04-bench/automatic/recovery-timers.test.mjs) needs the second lab result before the first. Reversing that order, shortening the budget, or changing the claimed payload invalidates the example.

After the simulated recipient commit in `80008537`, reopening at 10,000 ms produced a second booking. At 10,001 ms the same attempt expired. The earlier statement that a separate cutoff search found no example could sound like a contradiction. It now says which search ran out of examples. The committed booking is stronger evidence of reachability.
