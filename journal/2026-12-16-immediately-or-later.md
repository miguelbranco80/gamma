# Immediately or later?

16 December 2026

The publisher asks for the current revision, gets `Head` and queues an edit. If the repository moved, it can ask again. The first answer plainly cannot decide what the second read returns. Asking about every subsequent write obscured what the implementation does immediately.

Keep the old question. Where both immediate and later writes are possible, add a [second one](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-scopes.mjs) restricted to that exact decision. We also need evidence that the writer can run. Start a real publishing task, flush the assigned batch and examine the claim at the adapter before answering the new write. No test inserts an invented writer or supplies a local receipt.

On the [indexer](../04-bench/exp5-publish/indexer.gamma), fixing the read request and reply fixes all six fields of the immediate write. The four fields of the edit also survive within one execution. Two [independently replayed histories](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/writer-exchanges.test.mjs) with the same earlier answer can disagree later about which revision they saw and whether to accept the edit.

There are now examples in all twelve programs with candidate writes. Six individual questions lack examples. One needs a local answer and another item. The other five involve paths through the parallel checks before payout.
