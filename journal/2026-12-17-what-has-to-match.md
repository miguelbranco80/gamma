# Which receipt fields make the locker show Opened?

17 December 2026

The pickup service expects a slip and the same parcel, station,
bay and lease. Its first public reply table could not say this.
It knew how to split on one count or flag. A count alone cannot
tell whether a reply describes the saved slot.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-fields-decide-the-answer)
asks what each destination requires, then tries to prove the entire
table from the decision paths. It checks the condition again against
the actual inputs and stored values during SQLite replay. The
[controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-conditions.test.mjs) exercise
160 locker scenarios. Removing the lease test lets a wrong lease
open the locker on the direct and recovery paths. Removing it
only in the final solver query leaves the examples unchanged but
admits a counterexample.

The same technique found all four outcomes in the race timer,
including a tie and a pending first answer. We checked both orders
for six times per lane with both the original and reversed winner
rules. The new temperature tests also combine a zero reading with
a Boolean or with the starting city.

Across the same 46 programs, the [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-table-audit.mjs)
went from 16 tables with 56 histories to 29 with 117. Four of the
remaining 21 needed more complex conditions. Two lacked an executable
radio booking. Five had no direct literal for one destination, and
ten fell outside the supported decision or replay fragment.
