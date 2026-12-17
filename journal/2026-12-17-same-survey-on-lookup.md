# Does the lookup still name the original survey?

17 December 2026

A reviewer sees `Atlas.find(survey, species, ...)` change to
`Atlas.find(entry.survey, entry.species, ...)`. The [census](../04-bench/field-trial/README.md)
gets observer names and counts from later events. Its saved entry is
not a constant. Our earlier whole-record check left the comparison
unresolved in both directions.

[Follow one field](../compiler/src/refine/carried/fields.rs) through the
actual assignments instead. If a launch parameter appears to explain
it, replace the read in a private copy for comparison. Before crediting
that result, [recheck every incoming write](../compiler/bin/model/refine-launch.mjs)
in each original program, including stays, re-entry and partial updates.
An impossible guard cannot excuse an inconsistent assignment.

The [tests](../04-bench/automatic/refine-launch.test.mjs) exercise a
corrected census count and a lost receipt. A separate example takes a
record in both directions across states. Seven writes preserve its ID.
Changing a single one loses the proof. Restoring a different ID directly
in the database distinguishes the implementations despite that ID being
valid for the record type. Loading a prior version can do the same.
The new argument only applies to fresh instances on one release.

The 40 census comparisons now prove all six intended refactors both
ways. None of the fourteen behavioral edits gets a proof. This required
no additional field marker or owner theorem. A shared mistake in both
versions would still look equivalent.
