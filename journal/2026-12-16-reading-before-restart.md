# A reading from before the crash

16 December 2026

The last stock reading is useful for a proof and no longer visible in the private state at the dock. The restart test still knows what the adapter received. It also knows which answer the caller actually committed. We can use those records without adding a field to the application.

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/request-limit-recovery.mjs) checks the original input, command bodies and settlements. It carries forward only readings the program actually handled. Each continuation independently gets the history up to its own crash. An answer in a different continuation cannot supply a missing reading.

For the original [depot](../04-bench/auto-holdout/supply/app.gamma) this made 30 comparisons before a kill and 280 after restart. Repeated paths count more than once. The generated execution made a further 45 comparisons. The earlier ordinary samples alone never reached the move.

[Changing one recorded answer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/request-limit-replay.test.mjs) broke the agreement with delivery. That makes the evidence unusable. Changing both copies together exposed a reserve violation on the dependent branch. Substituting a pack size of five also failed on a six-unit move.

These are checks of actual simulated decisions. A limit based only on an ordinary caller payload can still be checked in the generated execution but gets skipped in the cold worker. This audit also leaves local partners out.
