# Did a fourth request reach the adapter?

17 December 2026

Changing a check from `>=` to `>` used to yield a difference
in `pending[0]`. The last comparison step showed a fourth request
at 15 ms. Could the adapter see it?

[Two fresh SQLite instances](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/cutoff-trial.mjs)
ran the same pumps at 0, 5, 10 and 15 ms. The adapter returned
`TimedOut` immediately. The candidate queued and settled its fourth
request with `Expired`. Three calls reached the adapter in each
run. Extending the deadline to 16 ms instead let the fourth call
through.

The [managed client](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/cutoff-pair.test.mjs)
supplied a useful control. With an unanswered adapter, advancing
the clock on each abort moved calls to 0, 6 and 12 ms. Neither
release queued work at expiry on that schedule.

A 13 ms window gave another surprise. Both versions had the same
upper bounds. Prompt pumps saw three calls apiece. Delaying the
first retry to 13 ms exposed an extra queue. Comparing upper bounds
alone would have missed it.

The [new comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-changes-if-a-retry-queues-exactly-at-expiry)
keeps the bound, the schedule and both counts together. It assumes
ordered clocks through dispatch and timers that never fire early.
No recipient took part.
