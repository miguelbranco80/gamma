# Did the Writer keep the second caller?

17 December 2026

A Writer has no ordinary public create. Feeding it a record with two invented customers would tell us nothing about the binding between a suspended caller, its subject and a batch. The last two open starts were the payment Writer and the publication Indexer.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/start-assigned.mjs) uses the generated task and the store’s queue. It drives the caller with scripted responses, asks SQLite to allocate a batch and reconstructs the assignment on disk. It tests one caller, two callers and the two in reverse order. On reopening, each caller, ordered subject, state, owner and pending command must match. The startup equations apply to valid committing starts. These histories are examples of how the inputs arise.

One edit drops the second item from the outbound payment write. The queue guard rejects the pair. A subtler edit sends both, but saves None. This passes the guard. The review now points out that the single and paired examples produced the same Writer state. The durable queue still knows who is waiting. Completion is a separate question.

I ran the [startup audit with graph comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#who-supplied-the-second-item) on the 51 programs at `745d8f2`. All 47 direct and four branching rules passed. All 51 direct histories matched the projection. I also ran `review --recover --peer` with the older payout caller. The 86 focused tests passed, including [five changes after the last live store check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/start-assigned.test.mjs).
