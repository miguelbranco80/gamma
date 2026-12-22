# A receipt that can show the change

18 December 2026

We made the [ceramics desk](../04-bench/automatic/receipt-study/intervening/README.md#what-if-the-original-receipt-never-shows-the-difference) ignore recounts for the smallest load. Every correction we tried against the first receipt agreed. Trying one thousand more recounts against the same load would not have helped.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-intervention-search.mjs) can now move the initial quantity and matching receipt together. It proposes new inputs. A fresh build checks that the write really goes out, that the lookup still uses the same key, and that the additional caller changes the display. The final proof uses the original, unrestricted comparison. A restriction used to find the example cannot quietly become a premise of the conclusion.

A [separate truth table](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/intervening/matrix.mjs) combines four switches in sixteen programs. Across timeouts and interrupted owners, four comparisons showed a change under the first inputs. The guided search found the other 28. The independent table counted 3,096 display differences in 96,000 finite comparisons. None contradicted a claimed condition.

One result is especially useful for review. A second possible rack name can invalidate the claim that a particular label is necessary even when every reported example uses it. The proof has to ask for that counterexample.
