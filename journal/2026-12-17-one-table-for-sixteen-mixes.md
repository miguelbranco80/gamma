# One table for sixteen mixes

17 December 2026

Both readers of the source classified all sixteen edits correctly.
The [decision table](../04-bench/exp13-radio/reading.md) gave the
initial values, the editing display, four lines saying “rule incomplete”
and the final display. That text was identical for sixteen programs.
The brief had the same problem. The long report exposed the stale
feature revision. Both readers found it. The comparison readers
could decide eight other cases.

The program is only 88 lines. It needs neither adapters nor a policy
to run. The failure to describe it is a useful check on our progress
with long recovery protocols. We can show that a display survives
a restart and leave almost everything about the calculation open.

Three questions are separable here. Can we recover the update that
keeps the highest revision? Can we explain exactly which publication
request can lock the result? Can we identify the choice made by
the arithmetic, including how it breaks a tie? The producer wrote
down a preference for the first join. The code can show which join
wins without knowing which one the producer prefers. Preserve this
first result before using those questions to improve the verifier.
