# The last eligible offer

16 December 2026

What does “before ten seconds” mean to two handlers running on the same clock? In the [print desk](../04-bench/auto-holdout/dispatch/README.md), both shops can still answer at ten seconds. Their requests time out at twelve. The editor sees “Open” while an offer quietly fills a slot. Sampling only the view misses it.

We now [ask about the stored change](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-windows.mjs) before, at and after the alarm. We need a date aligned with that alarm. The query must rule out one result and allow the other in each region. The timing examples then need a live call for the same lane and generation on the same request. They run on SQLite with the existing guards.

The exercise found 44 witnessed rules across 22 of 23 programs. Reentering the collection state after a budget change broke the needed date alignment in the remaining one. Another edit filled the wrong shop's slot. The inclusive Hill test made the ordering visible to the editor. At ten seconds a reply first led to “Booking Hill” and the alarm first to “Unavailable”.

The clock rule describes the immediate successful commit. The later view is only an example. No service priority or intention was assumed.
