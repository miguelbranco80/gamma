# The order can disagree with Ready

18 December 2026

The [proof](../04-bench/automatic/shuttle/README.md#which-count-is-required) allows arbitrary revisions. A clear example needs just two. Start with one passenger. The teacher says two, then three. The depot offers four places. Every plausible source now has its own number.

The [new replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shuttle/read-live.test.mjs) actually dispatches the quote before the first correction. The same live claim must survive to answer the group of three. We check the pending order, start fresh four more times and change only the count in the booking reply. This gives 35 stores over the seven programs.

Two versions order one or four and announce Ready on a receipt for three. Each asks the school to call the depot when the receipt matches its own order. A third orders three, then announces Ready for one or two as well. This is a useful example to show even before deciding whether the school regards the last count as binding.

We also tried a contract that blocks the suggested order, a number type with only one legal value, mismatched revisions, a changed receipt and a changed outbox. A failed search supplies no example. A real execution contradicting the derived rule must stop the check.
