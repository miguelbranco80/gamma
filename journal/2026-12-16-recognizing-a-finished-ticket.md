# Can a reader recognize completion?

16 December 2026

At the bank the money can be posted while the ledger is still working. A payment client reading [version two](../04-bench/exp4-payments/payout.gamma) needs to treat both `Pending` and `Posted` as unfinished. Version one has only `Pending`. We can read that distinction straight from the executable views, without a policy spelling out either vocabulary.

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/view-completion.mjs) asks for one observable difference per unfinished state and terminal result. This is stronger than testing a handful of successful calls. Every declared state participates, including unreachable ones. Two fields may do the job together. One [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-completion.test.mjs) gives unfinished work equal bits and finished work unequal bits. Flipping one bit destroys the distinction. An independent enumeration checked all 6,561 partial tables for two live states and two possible results.

Across 22 programs, ten of 13 relevant view versions separated every pair. Removing owner contracts gave the same answer. Three cases stayed open. A stored shelf name can be arbitrary text. A computed print outcome may always be one of three labels. Both look unknown to a view in isolation. The difference matters when reporting an actual ambiguity.
