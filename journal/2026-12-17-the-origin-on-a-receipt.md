# The origin on a receipt

17 December 2026

A transfer is recorded with one origin. The service answers with
a receipt that contains a reference and the whole transfer. If its
origin disagrees, does it matter whether the answer came straight
back or from a lookup after timeout?

The [older comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-recovered-receipt-change-the-answer)
already showed a disagreement. The generated receipt had an empty
reference. Many fields differed. A reviewer still had to work out
what mattered. The new sampler reuses the real request inside its
wrapper and changes one field. Both paths end in Done with the
matching request. Change just the origin. Now the direct reply goes
to Investigate. The lookup still reaches Done.

A second problem obscured the example. Sorting the keys to check
their equality also changed which public difference we printed.
We now keep the program's field order and show the phase first.

We [replayed the earlier prefixes](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/receipt-selection.mjs).
Four differences remained four. The number with a control that
isolates a single scalar rose from three to four. This gives a
reviewer a more specific question about trusting a lookup. Clocks
on the direct and timeout paths still differ. There is no inference
that a real service can or should produce a mismatched receipt.
