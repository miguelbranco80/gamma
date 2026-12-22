# Does anything else limit a broken retry counter?

17 December 2026

A counter reset in payout lets a sixth call through. Can it queue a million? Under a nondecreasing clock and standard persisted timers, no. The [derived upper bound](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-deadline-limit-retries-if-the-counter-breaks) is 103,680 per fresh instance. The ordinary program already has a stronger unconditional bound of five.

The existing checks establish a shared cutoff and compare each queue decision to it. The new part is a lower bound on time between consecutive payments. Start at every state entered by a payment. Follow all the branches until another payment can queue. Relative alarms contribute their delays from entry. A stay leaves that clock alone. Recovery can report a lost write immediately, and the following lookup can take zero simulated time. Charging the ten-second timeout on every path would be wrong.

I checked a small shelf reservation in SQLite. With a 15 ms window and a 5 ms alarm, immediate recovery reached the strict limit of three. Allow the boundary and a fourth request queues, only to expire before handoff. Separate tests shortened the persisted alarm and rolled the clock back. Both exceeded the strict limit. An older deferred alarm can also bypass a later delay.

The first version needs a matching observed firing to credit an alarm. This can lose the result on short windows where recovery is faster than the automatic example. That is a limitation of the evidence we use, worth testing against the executable entry instructions.
