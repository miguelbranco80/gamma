# Neither and both miss the difference

17 December 2026

Try a scan with the correct dock and van. Then try two wrong IDs.
Both the correct program and the faulty one call the service on
the first scan alone. Now change just the van. One program still
reserves the bikes.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-identifiers-have-to-match)
proves which combinations queue the order. It also requires a real
execution for each combination starting from one history. On the
[depot](../04-bench/auto-holdout/supply/app.gamma), the comparison mixes
a text field and a number. For the loan desk a single reversed
comparison lets a different patron take the loan.

An initial count looked encouraging. Combining these examples with
the previous ten comparisons raised coverage of known mistakes from
42 to 62 out of 96. But a scan example can also appear on an edit
that changes only a receipt. The [second count](../04-bench/auto-holdout/README.md#what-happens-if-only-one-identifier-matches)
compares the new example lines with the earlier release after the
single-program runs. Only seven of the 96 had different output here.
Even that comparison can reflect a different sampled time or a
missing example.

Adding the proof also displaced an entire caller sequence from two
short aircheck reports. The regression tests caught the loss.
Give a complete sequence priority over a single field rule.
The decision view keeps both.
