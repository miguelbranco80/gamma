# What can we learn without writing the key?

16 December 2026

An implementation can tell us which fields happen to agree, even when it never says which one matters. I ran the [same analysis](../compiler/src/verify/forward/identity/inferred.rs) on the original applications at `5a59ac6` after removing their contracts. Eleven kinds of answer are used to release work. Seven give a direct field equality at every close. That includes all four answers in the scheduler. Its wrong-child edit removes just the cancellation match.

The remaining four are budget and compliance checks. The calls carry the payment ID but each saved job has a derived ID with a suffix. A direct scalar comparison correctly stays silent. Matching strings alone could never tell us whether that naming scheme is the one the recipient uses.

We generated [96 alternatives](../04-bench/automatic/keyed-matrix.test.mjs) with two jobs and changed who was sent, saved, swapped, retried or closed. First we ran the programs with the old declarations and observed 752 releases in SQLite. In 72 programs a release used a different ID from the actual request. The keyed declaration rejected those 72 and accepted the other 24. These schedules include a caller arriving before the machine can handle it.

A [counterexample to usability](../04-bench/automatic/keyed-import.test.mjs) also surfaced. Moving a record into an imported module lost an unchanged ID on a counter update. The analysis now resolves imported records and aliases before projecting that update.
