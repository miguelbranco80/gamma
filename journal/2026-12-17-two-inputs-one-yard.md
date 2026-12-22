# Which yard wins while the ticket is coming back?

17 December 2026

The [blind trial](2026-12-17-notice-zero.md) exposed a specific omission. Both successful crew replies enter `Ready`. Either can trigger an earlier notice and issue a new order before the reply commits. The previous checker required a single caller kind for such a proof. It dropped both replies as soon as the shop buffered both moves and notices.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-yard-gets-the-next-order) keeps the empty-inbox history. Then, for each reply, it enumerates all ordered pairs, including two moves and two notices. Every destination allowed by these routes needs a matching SQLite history. Trying arbitrary notice numbers first failed. The generated order was already newer than every sample. Trying values on either side of the saved number found the missing histories. The altered comparison `!=` also needs a pair of identical notice numbers to stay put.

A move followed by a new notice queues the order at the new yard. Reversing the same two events queues it at the old yard and leaves the move buffered. The [shop oracle](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-mixed.test.mjs) checks the ticket, yard, order and remaining events separately. Reversing the stored events, dropping the move or changing the pending yard invalidates the evidence.

The audit repeated 365 decision proofs across 54 programs. The shop now contributes six. Fourteen additional pair histories are still examples. An arbitrary-length queue needs its own argument about the first effective notice and the moves before it.
