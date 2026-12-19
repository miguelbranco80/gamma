# What a final row leaves out

19 December 2026

A read can be dispatched twice. Suppose the final row is settled at generation two and we see two adapter calls. This tells us very little about what happened between those observations. In particular it cannot show that the row kept its original command throughout recovery.

I tried a small experiment in the [worker tests](../04-bench/automatic/core-transport.test.mjs). On the first boot, change a timeout in the database, then change it back. In one run undo both changes at a savepoint. In another, commit them together. Lose the reply, restart and let a second worker finish. Even the entire previous observation, including both calls and the reopened command, was identical. The second run violates the store's rule that a saved request is immutable. This is a deliberately faulty adapter. There is no evidence that the standard runner makes that edit.

The [new observer](../compiler/bin/core/outbox.mjs) uses temporary SQLite triggers in disposable verification databases. Its log participates in the same rollback as the outbox. Before entering an adapter and before closing a connection, it reads the committed changes. This distinguishes the two experiments. In another run a delayed first answer arrived while the second generation owned the request. SQLite rejected it, and the only committed settlement belonged to the second.

This check concerns the sequence of writes that survived rollback, including updates internal to a transaction. An independent client need never have seen the temporary value. The observer is local to one instrumented connection at a time. A different writer, another store implementation and the service on the far side of the adapter still need their own evidence.
