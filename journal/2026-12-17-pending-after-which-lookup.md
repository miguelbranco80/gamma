# Which lookup said Pending?

17 December 2026

Payout queues early approvals while budget and compliance are still running. We used to set aside the entire program when checking the public answer to a reply. That discarded information long after any approval could still be waiting.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-queued-input-change-the-answer-before-commit) asks which kinds of inputs could remain queued at the reply state. Does any exit enable a handler for one of them? Both checks in Checking can. In [the control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-fifo.test.mjs), an invalid approval followed by a valid one can change what a customer reads before the last passing check commits. We ran both orders and another version that retains an approval on the next entry.

Both cancellation operations, the bank post and the lookup are clear of this problem. The rules gained 21 committed histories across the four tables. One revealed a misleading shortcut in the short report. A lookup after a timed out payment can show Pending. Delay the request until the end of the six days and the same answer can mean NeedsReconciliation. The short replay now calls itself an example.

Of the 65 tables proposed in 49 programs, 63 now have direct proofs. Two remain open. A proof of the same public label across several possible committed states could still be useful there.
