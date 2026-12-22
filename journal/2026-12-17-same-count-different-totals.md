# The same count can precede different totals

17 December 2026

The [stocktake](../04-bench/auto-holdout/fresh/warehouse/app.gamma)
requires two matching counts before posting. Holding one count fixed
seemed to fix the result. That depends on which count we mean. A
count for the wrong bin can be handled in the open state and leave
the machine waiting for the first useful reading. In two SQLite runs
with identical inputs through that point, the two later readings
agreed in each run. The totals differed across runs.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-continuations.mjs) now
holds a particular occurrence fixed while allowing another instance
of the same event later. It keeps the earlier examples. Confirming
each comparison requires separate executions, including any fresh
requests issued after a refusal.

Two other edits taught different lessons. A print desk can save
both replies to one slot. The other stays empty, which forces the
winner's press name on every booking. That equality could describe
a mistake. A photo task can send its saved recipe again after a
crash. To extend an equality for the original save to later retries,
we need to check both the value being sent and the next saved value.
The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/exchange-terms.test.mjs) change
each independently and replay the solver checks. A missing proof
or failed search leaves a question open.
