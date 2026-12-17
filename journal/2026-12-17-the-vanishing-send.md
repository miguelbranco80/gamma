# The send that vanished after checking

17 December 2026

At the ordinary scan, the worker queues the offered number of bikes.
An extra write on the timer can send zero. Our independent reviewer
tried deleting just that send from an already validated copy of the
input to the solver. The [exit check](../compiler/bin/model/decision-coverage.mjs)
still passed. The branch and its destination were both present.
With that one send missing the rest of the proof looked convincing.

This required changing the intermediate data in memory. We found no
source program that bypassed the initial coverage check. It already
compares a separate walk of every send with the projected effects.
The gap was between checking the projection and asking the question.

Now the proofs of caller matches, quantities and dispatch dates can
reject later changes to the effects or terms. The [controls](../04-bench/automatic/decision-coverage.test.mjs)
delete a send, change an argument, change a cutoff and alter the
string table, among other changes. They run on ordinary, event and
receipt projections.

We still need the independent comparison with actual SQLite executions.
An expression can be wrong from the start. Its digest will then be
perfectly stable.
