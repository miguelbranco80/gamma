# Which order can be confirmed?

17 December 2026

Try changing one line in the [bike program](../04-bench/exp12-transfer/README.md#which-revision-can-count-as-held).
Keep the revision on the request and replace it with 17 in the state
saved after a lookup timeout. The test for accepting a permit still
compares five fields. Both paths use the same function. The program
can nevertheless send revision 0 and accept 17.

The [receipt proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-request-does-an-accepted-receipt-match)
starts with a terminal result identified from the decision table.
It checks all the incoming decisions, counts the writes and remembers
the argument at the queue site. A separate edit allows the inspection
to report “Held”. Both permit tests survive. The conclusion about all
entries to “Held” disappears.

A locker exposed a trap in our experiment. Replacing the saved lease
with a constant leaves the first example looking right when the solver
picked just that constant for the original lease. Varying the final
receipt alone cannot expose this. Searching for an earlier allocation
and replaying the whole history in SQLite did. The same search found
the second lookup in the bike program.

These are facts about successful decisions. A different edit asks the
fleet for the wrong job on retry. It still requires the original order
when accepting a permit. Keep the lookup and the accepting decision
as separate questions.
