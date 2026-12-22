# One signup, two answers

17 December 2026

One tiny [workshop edit](../04-bench/exp14-split/edits.mjs) subtracts
just the people at the window table from signups. The seats are still optimally distributed. The arithmetic
in the waiting column is now different.

A solver can explain the difference on a combination of saved values
that never occurs. Instead [ask for the discrepancy](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-replay.mjs)
when generating an example for each label. Keep the same search budget
and recompute from the stored context, preceding state, event and answer.
On this run one person signed up, took an aisle seat and counted as one
waiting. A separate edit put someone in the aisle with zero aisle seats.

The radio examples are useful too. One edit said nine seconds short
when the three lengths less both fades came to one second over the slot.
Another chose five seconds for a fade with zero available. The
[regression tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shared-calculation.test.mjs)
check the arithmetic from the histories instead of pinning which numbers
a solver must pick. Across the other 21 programs neither question
produced a spurious message.

This evidence can prompt an owner to ask what the column meant. It
cannot make a promise on their behalf, and absence of an example does
not certify a guess.
