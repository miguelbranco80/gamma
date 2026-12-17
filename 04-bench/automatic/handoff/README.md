# When can a reservation reach the adapter?

The [seat browser](browse.gamma) can preview availability or reserve the seat. A preview consumes an attempt ID without reserving anything. A [generated client](commit.test.mjs) runs against two SQLite files. The provider records each hold before replying, so rolling back the worker cannot erase the observation.

Use Node 24, npm and Rust. From the root run

```sh
npm ci
npm run build:compiler
node --test 04-bench/automatic/handoff/commit.test.mjs runtime/tests/transaction.test.ts
```

Begin five reservations one at a time inside transactions. Try starting the worker in each callback and returning its promise. The store already rejects asynchronous callbacks. That check alone comes too late. JavaScript runs the start of the worker immediately, before the callback can return. The two [pump methods](../../../runtime/src/runner.ts) now refuse the call synchronously. Commit one final reservation and pump after commit.

| Intervening previews | Committed hold ID | Attempt IDs at the provider | With the pump check disabled |
| --- | --- | --- | --- |
| None | 1 | 1 | 1, 1, 1, 1, 1, 1 |
| One between tries | 6 | 6 | 1, 2, 3, 4, 5, 6 |

Each worker has one committed hold. A private copy with one disabled check reproduces the earlier behavior. Deduplicating by attempt ID would miss the second case. This experiment assumes a single local owner and the stock runner. A host using raw SQL or calling its own adapter in the callback can still cause outside effects.

The [store tests](../../../runtime/tests/transaction.test.ts) also cover synchronous notifications. A committed callback may fail after the data is durable. See [how transaction hooks run](../../../runtime/README.md#shared-stores-and-hooks).
