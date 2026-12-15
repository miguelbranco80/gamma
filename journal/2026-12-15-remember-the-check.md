# A restart has to remember the check

A checked instance issued two requests for 100. We changed both and the saved context to 1. The configured worker refused to take them. Another worker reopened the database without `verifyContext`. Its generated command checks all agreed. Even a connection opened before the first worker could take both jobs.

[The store](../runtime/src/sqlite-store.ts) now records a database-wide requirement in the first transaction that uses the comparison. A rolled-back decision leaves no requirement behind. At the start of each outer transaction, after obtaining the write lock, the worker checks for that record. An earlier connection cannot race the decision by relying on a stale answer from startup. Resetting an abandoned read also runs inside a transaction.

The [connection tests](../runtime/tests/service.test.ts) cover an installed service, adoption during upgrade, earlier and later workers, recovery and completed tickets. The [compiled payment](../04-bench/delivery-audit/orders.test.mjs) still has two unclaimed requests after a worker forgets the callback.

This is a deployment rule. The persisted fact is that the application needs a check. It stores no orders or implementation of the callback. The host remains responsible for choosing a trustworthy verifier on every worker. Older runtimes and arbitrary SQL access are outside that agreement.
