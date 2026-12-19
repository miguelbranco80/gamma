# The clock and the pump

19 December 2026

I expected a clean result for the progress of approval to be compatible with a bad deadline. It was. Under an advancing clock the [finite model](../compiler/README.md#temporal-checks-in-the-core) leaves the approval state. The choice of exit still matters.

For each caller entry that competes with a due alarm, [the probe](../compiler/bin/core/races.mjs) takes a short path in the schedule. It asks for one set of inputs along the entire path, with the last event at the deadline or one millisecond later. The actual generated code must reach the proposed destination and issue the expected operations. It then recreates that prefix on a second SQLite file. The envelopes, outbox including generations, inbox, consumed IDs and timers must agree before reversing the order.

In [Payout](../04-bench/exp2-payout/payout.gamma) the checks passed at time zero. At 86,400,001 ms approval could still cancel the original timer and create a pending bank request. Pump the timer first and the same input leaves a rejected payout with no bank request. Both outcomes persisted. Cancellation during checking was subtler. Both orders entered `Draining` with the same commands and different saved targets.

The [camera](../04-bench/wildlife/crossing.gamma) has a separate clock comparison. The projected second beam looked possible in both bands. With `<` the sampled path produced no shot. With `<=` it worked exactly at the boundary. With `>` it worked only one millisecond later. This is why we now show which orders ran and keep unsuccessful searches open. Neither a deadline policy nor the impossibility of other schedules follows from these samples.
