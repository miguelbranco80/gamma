# Paid with no receipt

16 December 2026

A caller can see `Paid` without getting a receipt. We removed the receipt on [the payment ticket](../04-bench/exp4-payments/payout.gamma) and left the status and the stored result alone. Looking at the status could never catch that edit.

Even when the formal model has no vocabulary for a bank's posting identifier, it can tell us whether there is supposed to be one. The [automatic comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/public-answers.test.mjs) now compares `Some` with `None` on the same committed state as the status. Dropping the posting in either version, or the entry in the new one, disagrees with the original graph. A field literally named `tag` and a tag on the whole answer need different paths.

We tried changing each reachable answer across twelve applications. All 132 changes disagreed, including separate cases of a single result. These are tests against a fixed model. One more edit kept `Some` and substituted the ledger entry for the posting. It passed. The next question is how to check that copy and what an older client sees if both the program and the model have changed.
