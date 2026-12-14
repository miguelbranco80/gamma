# Replaying the original orders

The [first experiment](../04-bench/exp8-outcomes/README.md) had a useful advantage over a new test suite. It had already decided which of its deliberately broken histories should fail. Keep that judgment independent of the new implementation.

[The CI replay](../scripts/verify-outcomes.mjs) gives `gamma audit` the original approvals, the recipient’s SQLite rows and the terminal values read from the worker database. It assigns an operation to each job by how we launched it. Inferring that association from the outgoing payment ID would hide the very error under test. One control launches two equal amounts in the other order. A second sends each amount to the other destination. Only the latter should fail.

All 23 classifications agreed. Seven matched, 15 violated an obligation, and one stayed inconclusive after a crash before the debit. A violation must identify the expected operation and failure. For `wrong-id` the bank stored `other` instead of `case-1`. For `pi-repeat` the recipient stored two rows for `approval-P`. Retrying against a recipient that atomically recognized the same approval produced a single row and passed.

The [saved inputs and verdicts](../scripts/README.md#check-the-order-commit-and-receipt) let a reviewer replay either failure. These are local processes with observable databases. A deployed integration needs its own trusted operation identity and recipient statement. An activity log alone cannot show how many times the recipient committed.
