# Can two helpers fail in the same way?

17 December 2026

A cursor at frame 1 on an empty recording is well typed. Each field
is independently within bounds. Calling `next_second` on that cursor
produces a negative count, and validation rejects the window. The
comparison was trying to establish that both helpers succeed for all
typed arguments. It got a real counterexample to that claim.

For [the two audio edits](../04-bench/exp10-cue-meter/RESULTS.md#can-two-helpers-fail-in-the-same-way)
the relevant question is whether the **results and failures agree**.
The structural proof now compares the same subtraction, minimum,
record and validator. It can swap the spelling of a minimum when a tie
returns the compared integer itself. It can also put already evaluated
scalar fields in declaration order for comparison. Execution continues
to use the original code.

There are sharp limits. A pair of failing expressions can make the
first error depend on evaluation order. A tie between two different
records can expose the choice of branch. Gamma compares records by key.
A host that uses the bytes of an unsorted serialization can observe
the order.

The four known equivalent edits now check in both directions. All
eleven changes stay outside that proof. [Generated helper tests](../04-bench/exp10-cue-meter/refine.test.mjs)
compare both results and rejection messages on 49 inputs. This
retest used the released examples. The first score remains two of
four.
