# Closing the view while an upload continues

17 December 2026

A screen says “View closed”. We can promise that we closed the
screen. Promising that the upload never reached the shelf would be
a mistake. The same code and the same histories answer those two
questions differently.

I took an earlier [handoff experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-caller-finish-while-a-write-is-unresolved)
one step further. Hold the initial data and caller fixed, including
the event ID and simulated date. Stop before issuing the write.
Then let the triggering event run first. One test recipient stores
the exact request and another stays empty. Require the same public
answer on all three paths. Check the queue and the retired attempt
in fresh stores. With a lost reply the stop can retire a lookup.

[Six of 96 historical edits](../04-bench/auto-holdout/README.md#can-we-observe-a-difference-without-the-earlier-program)
show this contrast. All six older reports already showed a write
with two possible outcomes. The additional early history makes it
easier to see why one answer could be misleading. The other 90
edits lacked an eligible sample. We learnt nothing about whether
a stop is safe in those cases.

The [screen example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/stop-contrast.test.mjs)
deliberately accepts either ledger. Changing a persisted payload
or retirement status fails the check. This separates a disagreement
we can catch automatically from a promise someone still has to make.
