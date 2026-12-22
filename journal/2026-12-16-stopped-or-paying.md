# Would a restart turn a rejection into payment?

16 December 2026

Both releases agreed on new orders. Their declarations were compatible. The existing comparison visited every state. The [new migration](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-we-upgrade-between-two-replies) still changed a rejected order to a payment.

The missing moment was after the bank replied `Blocked` to the second request and before the first one finished. The migration read “someone replied” as “the check passed”. We stopped with one settled attempt and another still dispatched, then reopened two copies of the same SQLite file. The next `Good` reply left the old service stopped and the new one paying. An independent run confirmed the payment request and final answer.

A scratch matrix used all 16 Boolean functions over the two saved fields, with and without a rule refusing the rejection. We compared 192 reopened continuations on 32 release pairs. The original upgrade search missed all 20 observed changes. Sampling interrupted batches reproduced all 20 and reported none of the 12 unchanged pairs.

On the 22 examples, this added four distinct checkpoints. The [controls](../04-bench/automatic/upgrade.test.mjs) also cover cancellations and guard refusals. We still have to choose which payloads and histories to try.
