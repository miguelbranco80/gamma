# Can the store keep the second worker out?

17 December 2026

The first lock failed. A client could omit the option or open the file before another worker enabled it. Either way the retrying program could still produce two texts. Checking only when writing also missed an earlier claim about to enter an adapter.

[Exclusive recovery](../runtime/README.md#choosing-one-recovery-owner) keeps the existing ticket service lock on the store. Generated clients and shared stores can request it too. A successful exclusive open records the requirement in the main database. Cooperating future opens use the sidecar lock automatically. An older connection using this runtime checks again under the transaction lock and before handoff. Ticket startup rolls back the marker with failed binding or migration.

In [the four-process test](../04-bench/automatic/handoff/README.md#what-does-exclusive-recovery-prevent), only setup requested a lock. Each of six runs admitted one contender and turned three away. The retry edit saved one message per board. Another unprotected run saved 235 messages for 96 boards. Changing either the lock or the durable requirement broke the controlled two-worker case.

The lock excludes competing owners of this file. It cannot stop an adapter that ignores shutdown. [A real callback](../04-bench/automatic/handoff/recovery-owner.test.mjs) finished after the replacement, saving attempt 3 before attempt 2. A crash after saving can still leave an unknown answer. The provider needs its own evidence before a retry is safe.
