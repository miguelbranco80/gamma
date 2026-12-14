# Two ways to lose a write

Two edits waited on one [indexer](../04-bench/exp5-publish/indexer.gamma). We [killed the process](../04-bench/exp5-publish/recovery.test.ts) before and after a Git update. Both left a dispatched command in SQLite. Before the update, recovery had to issue A again. After it, the indexer found A's original decision. B lost the race in both runs. Even delivering A's original command again left exactly two log entries.

For comparison we [withheld a payment](../04-bench/exp4-payments/delivery.test.ts) before it reached its recipient. The caller stayed pending through 100 negative lookups. Withholding the first ledger write left both clients posted through 100 watches, all of them for Ann. Bob could not start a separate batch. In both tests releasing the original message allowed completion.

The difference is a recipient promise. This Git store atomically records a decision for each operation, including rejection, and can safely answer another identical attempt. A negative bank lookup alone does not rule out late delivery. Retrying every ambiguous write would be an unsafe default.

A separate edit revealed a deeper failure. At `8a82875` we changed only `$.edit.channel` on a pending `Repository.apply` command in SQLite. The wrong channel was published. Lookup detected the mismatch too late. The worker needs the caller's queued subject at dispatch, even after a restart.
