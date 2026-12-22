# Keep the receipt constant

18 December 2026

The [short example](../04-bench/automatic/receipt-study/intervening/README.md#see-the-actual-change) now says what changed at the packing desk. There is one piece on the slip. The caller reports two for the same batch. The same reply now leads to Check. Both the normal and recovered programs came from the one file under review.

The [runner](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-intervention-run.mjs) holds a lookup open and requires the dispatch to remain live through the extra input. The two other histories deliver the same receipt without that input, once directly and once after losing the write answer. We also check the recovered owner and the exact requests. A different product's receipt would answer a different question.

For the studio, any difference requires the same batch and a different count. If the direct reply shows Filed, those conditions force Check on lookup. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/intervening/review.test.mjs) rerun the solver and vary the clock, claim, stored evidence and public answer. An example can justify investigating a proposed test. Only an exclusion over the full comparison earns a general statement.

One problem remains with using the original samples. The first receipt may never activate the relevant behavior. We need a way to try a different valid start while preserving exactly the same receipt on both routes.
