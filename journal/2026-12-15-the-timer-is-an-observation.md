# The timer is an observation

The original [Pi workflow](../04-bench/exp7-pi/proposal.gamma) had a
review followed by approval and a short delay. A caller could require the
first two observations. Naming the timer in a policy produced `E0607`.

I extended the existing `seen` and `seen_since` checks to include declared
timers. A handled firing counts. Arming the timer or ignoring it does
not. I tried dispatching the same name through the public input channel.
SQLite still rejected it. The [controls](../04-bench/timers.test.mjs) also
compare the generated fairness clauses with and without the extra observation.

[The owner](../04-bench/exp7-pi/proposal.policy) now requires both
approval and `seen_since(Elapsed, Approve)` before the final write.
An edit that wrote immediately on approval failed `Inv_delay_fired`.
Skipping approval and repeating a write still failed their own checks.
I updated both independent sets of required names and the reviewed
policy digest.

Shortening the delay to one millisecond preserved the order of events,
so the standalone control check still passed in 26 states. A firing and an
elapsed duration are different facts. The model would give us very little
extra confidence if it simply took a duration from the program and compared
it to itself.
