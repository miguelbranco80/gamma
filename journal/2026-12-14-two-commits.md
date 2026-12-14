# Two places to accept one order

14 December 2026

[Both crash windows](../04-bench/exp3-embedding/README.md#what-still-breaks-outside-the-model) were real in the small application. Saving the submitted flag first left a submitted order with no ticket. Starting the task first let a payment reach the bank while the shop still showed a draft. The handwritten TypeScript control reproduced both.

Putting a pending delivery beside the order in the shop's own transaction made a difference. Even when the first delivery succeeded and the worker lost the reply, delivering it again joined the existing task. One bank call survived two interruptions.

The surprise for me was how far a bad receipt could get. An adapter returned B's ledger entry with A's operation and posting fields. Both fields matched A. The task consumed the right reply address and faithfully handed its caller the wrong entry. The new client's exact answer exposed the error.

I would keep the public status projection and the comparison with the ledger inside the next review. Neither disappears when the application moves into a smaller language. The useful boundary to test is a method that admits work from an existing database, with recovery and recipient checks included in what it promises.
