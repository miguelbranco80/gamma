# Same order, different boots

The new auditor accepts the same history for a direct success and a recovered success. That is desirable from the caller's point of view. It also means that two matching histories alone cannot establish that one execution reopened the database. A regression that silently ran the direct path twice could look convincing.

[The verifier](../compiler/bin/model/outcome-client.mjs) now stores each example's receipt in the recipient row. It used to reconstruct that field while reading the statement. A retained verification directory includes the final SQLite files and, for recovery, the two files at interruption. The worker has closed with a live claim. The recipient has already committed. Only then does the verifier start the second owner.

In the Pi example I inspected the files for the first order. The two preparation commands had settled, `Tools.finish` was dispatched under the original boot, and the recipient held `after:ONE,TWO`. After reopening, the old write was settled, `Tools.receipt` ran under the new boot, and the recipient still held the same single row. [The payment check](../04-bench/outcomes.test.mjs) requires the analogous evidence.

These files describe the local reference recipient. The [process death test](../04-bench/exp2-payout/intro/README.md#stop-a-bad-request-before-it-reaches-the-bank) separately exits inside a running adapter. Neither test can attest to an unobserved provider.
