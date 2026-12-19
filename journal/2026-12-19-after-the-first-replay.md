# What survives a failure in the last replay?

19 December 2026

The [transaction probe](../compiler/bin/core/group-run.mjs) first obtains concrete inputs for ordinary decisions, then delivers the later caller events *early*. It checks the actual deferred rows, the provisional revisions inside the transaction, an outside reader during every decision, the notifications after commit and a reopened store. A repeat with a deliberately injected exception checks the exact durable rows after rollback.

In [Payout](../03-designs/verification-core/payout.md#observed-between-transactions) the last passing check triggered two approvals. One bank request survived the successful group. Interrupting the second approval restored the two waiting messages and the previous revision. The unit of publication matters as much as the branch taken by each handler.

A tiny [packing machine](../04-bench/automatic/core-cli.test.mjs) caught a mistake in the new scheduler. Two requests arrived early. The first replay entered a terminal, leaving the second queued. The JavaScript graph carried forward an internal marker for an unfinished transaction. TLC treated the terminal as committed and the independent check refused its cycle. The graph now derives that marker afresh from the current state and queue. A [greenhouse run](../04-bench/automatic/core-defer.test.mjs) independently confirmed one untouched row after terminal entry and reopen.

These are experiments on a fresh SQLite store. A deliberate exception at a nested decision tests rollback. It says little about sudden power loss or a replica reading another database.

Adding one queue variable changed which [BoxOffice cycle](../04-bench/automatic/core-pump.test.mjs) TLC chose to print. Two regression checks now construct the earlier paths explicitly, check each edge and the fairness condition against the graph, then require the same two disagreements at decisions four and seven. TLC still has to refute termination and justify whichever cycle it finds.
