# Did the playout request ever reach the console?

17 December 2026

A [radio booking](../04-bench/auto-holdout/radio/app.gamma) compares
five receipt fields with the saved cue. Our solver proved the cases for
both the queue and lookup. The replay tried to hand off a request after
its cutoff and never got to see a receipt. Both tables stayed open.

We can choose the station, slot, break length and airtime when
constructing a test. The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-table-run.mjs)
now asks for a matching request that's early enough at issue.
The proof still covers the original domain. The worker must really
hand off before a normal reply can count. An expiry still needs the
worker's own expiry path.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-conditions.test.mjs) vary
all 32 combinations of correct and incorrect receipt fields, both
directly and after a lookup. A one-millisecond window suffices for
a handoff in the same tick. The timeout arrived three seconds later.
Requiring a reply before the cutoff would lose that history. With
the cutoff set to the issue time, neither table could be replayed.

On the same 46 programs the count rose from 29 to 31 tables and from
117 to 127 histories. The remaining 19 need a wider proof fragment
or a different kind of observation.
