# When both callers still wait

19 December 2026

I expected the best test to be a restart after Writer has published the first receipt. That is a real distinction. We need both an immutable answer and a second obligation in the same store. It was also a poor test for one of the edits.

I gave the Git publisher's Indexer a second version. In the migration for Reading I dropped the tail of the current batch. A one-item run passed. Reopening after the first publication also passed. By then the tail had already become the head. The only place to see the mistake was earlier, with two assigned items and no answer. The copy opened. The next publication tried to finish with a second ticket still outstanding. The runtime refused the transaction.

There was a second trap. The initial Payout search used identical strings for the saved permit and posting. Substituting one for the other preserved every view. Asking for different saved values exposed the changed receipt immediately upon reopening.

The [restart comparison](../compiler/bin/core/restart.mjs) now forks the same SQLite backup at each committed action. The old side must reproduce the remaining history first. The [tests](../04-bench/automatic/core-upgrade-live.test.mjs) distinguish what a client reads at open from what happens on the next command. These are controlled executions. A still untried arrival order or a different storage answer can change the result.
