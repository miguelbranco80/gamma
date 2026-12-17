# A range and a note

17 December 2026

One unresolved comparison in the [mix desk reading](../04-bench/exp13-radio/reading.md)
looked embarrassingly easy on paper. Keep the incoming sheet exactly when its revision
is newer. The rewrite keeps the saved sheet when its revision is at least as new.
The helper's second parameter is a sheet whose revision must be positive. The
comparison could validate such records but stopped trying to list the fields as
soon as it saw the alias.

The [small change](../compiler/src/refine/scalar/induction/expressions/replacement.rs)
separates the two jobs. Use the underlying record to enumerate the fields.
Ask the existing checker about the actual parameter and result types.
The ordinary two-file review then accepts the reversed comparison.

For a control independent of media, I used an [interval carrying a note](../04-bench/automatic/refine-structured.test.mjs).
The two bounds have to be ordered. Moving the note into a conditional branch
is harmless when the test follows from that order. Demanding a gap of two
instead of one erases the note for (8, 9). The generated helper returns the
empty string there and the proof refuses the edit. Making the returned
interval invalid also fails, as does making the input type empty.

This is one small part of explaining a release. The comparison still needs
both programs. It says nothing about whether a tie ought to replace a sheet.
