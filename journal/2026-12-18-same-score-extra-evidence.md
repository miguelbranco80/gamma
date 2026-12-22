# The same score, with one old question resolved

18 December 2026

We [repeated the 460 reviews](../04-bench/auto-holdout/README.md#do-the-verdicts-change-with-better-examples) at `24869476`. The classifications match `5676342`. Looking only at the endpoints would have missed a regression. An intermediate run left the two-loan return open in both single and paired review. The queue check now accounts for every exit even with an open scalar guard. That gives a useful comparison again. At launch the old queue holds the first return. The new queue already has both. No service needed to answer for us to see the difference.

Another question was whether changing the review would change the old reply experiments. We repeated the read checks and SQLite continuations against both intervening and current captures. The full output was byte-identical. For 481 questions both a match and a mismatch took the same exit. For 140, changing one field changed stored data. The next step is to separate a difference that disappears from one that survives to the adapter.

The [projection audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-projected-values-are-still-open) at `58905840` also finished. All 21,927 individual edits were detected. This helps us trust the representation that the solver sees. It would faithfully preserve a program that sends a payment to the wrong person. That is why the earlier comparison and the independent histories matter.
