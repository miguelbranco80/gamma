# One input between loss and receipt

18 December 2026

Consider two ways to see the [studio slip](../04-bench/automatic/receipt-study/intervening/README.md). One is a successful reply. The other is a loss, a single recount while the lookup is outstanding and the answer to the lookup.

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-intervention-proof.mjs) has four decisions. The original two-path check connects the lookup directly to the state after loss. Keeping that connection alongside the new one would force the read to agree with both the old and revised counts. A [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/intervening/proof.test.mjs) restores that link. It erases the difference we were looking for.

There is a second temptation to set all the clocks equal when keeping the receipt fixed. We tried a program where the answer changes only if the recount arrives later. One millisecond is enough to make the simplified model wrong.

The comparison now asks which candidate conditions must hold whenever a display differs. It separately checks whether a specific direct answer and those conditions force a particular recovered answer. An extra hidden requirement can defeat the second question without changing the first. These queries concern one handled caller that stays in the waiting state and leaves the read outstanding.
