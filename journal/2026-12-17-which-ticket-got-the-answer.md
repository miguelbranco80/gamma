# Which ticket got the answer?

17 December 2026

A receipt arrives and the Writer starts looking for another one. Does that next request refer to the same payment? In the [two-caller case](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#who-gets-the-receipt-when-another-caller-is-waiting) the correct answer is no. The receipt belongs to the head of the batch. The watch is for the tail.

The event projection used to keep the fact that the Writer replies. I added the actual item, answer and position among requests to the existing projection for these checks. A [separate structural traversal](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-peer-audit.mjs) still accounts for reply sites. Both expressions need a solved field comparison. In one edit the new request precedes the local reply. Reversing that order in the proposed rule invalidates it.

The [SQLite tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-peer.test.mjs) go through the assigned queue into the resumed caller. A changed subject, even with an unchanged waiting state, loses credit. In another test a veto leaves the original ticket unresolved. That distinction matters when reading the proof. The host can still reject the handoff. Examples simulate the external replies and the host check.

The five paired sources contributed 35 proved handlers and 39 examples. The same inventory now covers 355 of 359 remote handlers. In the other four a waiting approval can immediately change the state again. They need a separate account of the end of the transaction.
