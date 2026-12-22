# A late alarm can strand the worker

16 December 2026

A timer is due after two milliseconds. To reach the [stalled branch](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/deadlock-path.test.mjs), delivery has to wait until twenty. Firing at the first legal instant is sensible in an example driver. It is a bad assumption for proving that an execution is impossible.

When sampling misses, the [path check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/deadlock-path.mjs) now considers all source routes with the proposed events and state names. It carries saved values and the active timer forward. Staying can keep the timer, firing consumes it and re-entering can create a new one. A final request is also work. Dropping older queue contents can introduce spurious possibilities, so positive evidence still needs a real store and the runner’s answer to `wake()`.

The [runner](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/deadlock-replay.mjs) confirmed a stop after 31 simulated days, the late alarm, a pair of coordinated caller inputs and a particular numeric reply on a nonzero starting clock. Re-arming the timer defeated the empty-queue claim.

Source induction can exclude a state everywhere. A path argument can rule out just the proposed sequence. In both cases we keep the failed model check visible. We have not proved progress over every alternative execution.
