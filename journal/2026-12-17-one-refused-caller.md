# Which rule refused the call?

17 December 2026

A [route selector](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-refusal.test.mjs) queues
a sign change for a positive lane. Its executable rule accepts negative lanes.
The old short review showed an upper bound of one adapter call and said
nonterminal steps leave work. Nothing told me whether I could ever turn the sign.

The new [refusal trial](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-refusal.mjs) records the
actual input and retries the prefix in a freshly compiled program against
SQLite. The same named guard has to reject the step. We compare durable
rows and observable activity across the attempted transaction. A swallowed
error, a timer moved by one millisecond and a consumed event ID all make
the observation disagree. The CLI shows the rejected input and the guard.
It leaves the table open. Deliberately rejecting some callers is normal.
One rejected caller leaves open whether *all* requests from that branch
conflict with the guard.

I also ran [178 independent schedules](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-clocks.test.mjs)
with the compiler choosing none of the arrival times. Thirty-two pairs of
approvals overflowed the six-day deadline and rolled back. A payout alarm
that had been due for days still triggered a second write one millisecond
before cutoff. At the cutoff and a millisecond after, the machine reconciled
instead. A timer becoming due tells us when it can run. The clock when
the worker actually handles it determines the action.
