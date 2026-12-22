# Any earlier request

17 December 2026

To check a reply against every earlier write, we can remember one
arbitrary write. A [separate counter](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-origin-model.mjs)
advances for each actual queue. Remember the first request and allow
a chosen position to overwrite that memory, keeping the whole record
together. Selecting the middle of three now exposes a change there
even if the first and last agree.

There is another trap when a retry returns to its very first waiting
state. At the beginning there is no record to remember. Asking for
an unconditional field relation can discard a true fact about all
later visits. Condition that relation on the count being positive.
Independently check whether the receipt decision requires a positive
count. A new request made during that decision cannot help.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-origin.test.mjs) include
a retry through the same waiting state, a constant used across writes
and a changed middle request. The public review still flags overlapping
writes. We tested that batch directly in the analysis and SQLite.

In the [historical audit](../04-bench/auto-holdout/README.md#can-a-receipt-confirm-another-request)
the three remaining routes all allowed a second request. All eleven
of their field comparisons held against every earlier write. Of 702
questions, 687 now have equality proofs and 15 have concrete differences.
This settles those selected comparisons. It cannot tell two attempts
with identical data apart or establish what a recipient actually did.
