# Two heads in one step

19 December 2026

Suppose Ann and Bob have both paid. The worker receives Ann's confirmation, proposes a reply to Ann, starts watching Bob and saves Bob as the next subject. Which one is the head of the queue?

The [store](../runtime/src/sqlite-store.ts) gives two answers. It checks the proposed answer against the old prefix and the next command against the prefix with Ann removed. I kept a separate copy of the original assignment in the [observer](../compiler/bin/core/batch.mjs). It advances on a proposed answer independently of the worker's state updates. No equality with the saved data is given to the proof. Even the candidate match comes from the record shapes.

The [first run](../04-bench/automatic/core-batch.test.mjs) proved both comparisons and the caller's `own_receipt` predicate. The caller supplies the rule. Its request was already admitted for this immutable subject. The answer still has to pass for every such caller. Deleting one comparison produced a three-step symbolic history with the right operation and the wrong posting. Keeping the old head in the command alone lost the queue rule while preserving the cursor. Changing only the caller's rule changed the conclusion.

Then I changed the ledger entry in the receipt. Every declared Gamma check still held. A true statement about operation and posting can coexist with a completely false ledger reference. We need a separate question about copying the evidence and an independent record of what happened.

The same queue observer proved the corresponding prefix properties of the [Git indexer](../04-bench/exp5-publish/indexer.gamma). The repository's decision needs separate evidence too.
