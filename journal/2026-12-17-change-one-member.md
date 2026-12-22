# Change one member

17 December 2026

A field of type `Int` can still be limited by the record it belongs
to. One member of a ticket has to be a seat from two through nine
apart from five. A different member has to be a fee from one through
three. The declaration of the integer alone tells us neither fact.

[Take any accepted record](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/input-range-records.mjs),
replace one field and leave all the others alone. Can we reproduce
the whole validator with just a list of intervals for the replacement?
First require an actual valid record. Then check that the answer holds
for every valid starting record. A separate protocol run tries the
boundaries with the whole payload present.

On the [mix desk](../04-bench/exp13-radio/reading.md), twelve missing
ranges now have proofs. The sixteen numeric fields need six distinct
proofs. The three submissions share a type. On the wider [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-one-field-vary-independently)
all 81 paths in 58 programs checked.

A counterexample to independence matters just as much. Forbid just one
pair in the middle of a table. Both numbers can separately take every
value, yet explaining each as unrestricted would give a caller the
wrong answer. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/input-ranges.test.mjs)
leave both fields open and still prove the independent third range.
A useful further step would show the disallowed combination itself.
