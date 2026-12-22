# Who owns the request after the first answer?

17 December 2026

A payment Writer can answer one task and start watching another
payment in the same decision. A rule about the current caller would
check the wrong payment. Assuming there is a second caller would
also hide a bug where the Writer invented one.

We already had a [relation between the saved state and the actual queue](../compiler/bin/model/guard-queue.mjs)
for earlier decisions that committed. Now we use it *before* this
decision. Whenever the outgoing request is active there must be
a second subject, and the request has to pass against the queue
left after answering the first caller. A fresh run checks that the
right task resumes and the other one keeps waiting.

In a [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/followup-peer.test.mjs) the
guard rejects a gross amount of 9,973. The first payment is 1,123.
Ordinary examples still succeed. The general proof stays open.
With the rejected second payment the real SQLite transaction rolls
back, including the first answer. A separate veto on the resumed
task can also cause rollback when request admission is proved.

Counting the old 18 directly guarded handlers missed six whose only
outgoing rules read a queue. The [expanded audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-caller-owns-the-next-write)
finds a proof for all 24 eligible handlers in the current corpus.
Only two sending sites advance the queue. The experiment still
depends on a Writer with one or two assigned callers.
