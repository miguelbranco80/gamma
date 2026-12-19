# When the second caller arrived

19 December 2026

I tried the [order experiment](2026-12-19-two-orders-one-decision-sequence.md) on a shared store. Writer has started a batch for one caller. Its write has been submitted. The second caller now posts a request. Only then does Writer claim the first watch. The two callers remain distinct, the second ticket stays outside this batch, and the watch times out.

I changed the joint graph to require the first watch claim before the second caller started. The previous checker still matched the complete publication history. Each individual machine also matched its own steps, including the order of adapter calls. Writer's own revision stays the same across all three decisions by the other caller. A local revision cannot show which machine moved first.

In the [shared replay](../compiler/bin/core/paired.mjs) the ordering evidence now contains the revisions of all live and completed participants in the same database. At each action, check the actor and that whole set against the committed prefix. The [product matcher](../compiler/bin/core/joint-history.mjs) uses the same search over intervening clock movements as the endpoint matcher. An answer and the resumption of its caller advance two revisions in one step. A claim cannot slip between them.

The [changed graph](../04-bench/automatic/core-linked.test.mjs) fails at the missing claim. The original one succeeds. This comparison uses the single SQLite store with sequential pump rounds and one batch. There is no cross-database snapshot or progress claim hiding in the result.
