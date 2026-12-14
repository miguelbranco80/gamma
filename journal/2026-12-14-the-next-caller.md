# Which caller owns the next command?

We reproduced the wrong-channel publication with one altered SQLite field. The [new test](../04-bench/exp5-publish/recovery.test.ts) checks both channels and attempts to reopen the database before repairing the pending command. Neither channel advances. Restoring the original destination lets the first edit complete.

What made this work was an independent reference. The worker could read back its own copy of the edit and agree with itself. The [new clause](../QUICKSTART.md#enforcing-an-exchange) instead binds values from the outstanding local calls after checking them against their original callers. The worker compares its actual outbound request against those values.

The timing matters. The [payment Writer](../04-bench/exp4-payments/writer.gamma) can answer Ann and start watching Bob in a single decision. Comparing every send with the head at the start of the transaction would reject the correct program. We predict the remaining queue after the proposed reply, then check that reply and commit everything together. Dropping Bob from the initial write or watching Ann twice now fails before those commands reach storage. In the latter case even Ann's proposed answer stays uncommitted. Reopening with the healthy worker finishes both clients with one ledger write.

The queue supplies a reference within one store. It cannot tell us whether the provider really published or wrote the ledger entry.
