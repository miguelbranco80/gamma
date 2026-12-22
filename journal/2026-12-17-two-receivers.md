# What if the radio needs two readings?

17 December 2026

A radio stores a reading from each receiver. Pressing `Mix` gives
silence, plays a sole reading or picks a winner between two readings.
The ranking proof already checked which receiver won. Yet the
ordinary handler search could only show three of five exits. Repeated
updates to one receiver used up short paths without ever filling the
other one.

[Another search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-witnesses.mjs) follows
the fields needed by the missing branch backwards through earlier
decisions. It tries independent updates and distinct records. It also
keeps the unrestricted comparison because some exits require a tie.
The original search, proofs and earlier histories stay in place.
Candidates face the same executable and database checks.

With three comparison fields there are six orders, eight choices of
direction and two final tie winners. Across those 96 programs the
[general handler search](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/choice-matrix.test.mjs)
went from 288 to 480 of 480 requested histories. A separate numerical
comparison checked both joint winners. We reran the 576 solver
answers for the five exits and the rule on each version, in addition
to checking the ranking histories. The shipped 54-program audit
still had 130 complete handlers, 207 examples and 14 queue trials.

Search remains bounded. An absent receiver, an overwritten sibling
and a rejected booking [still leave gaps](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-witnesses.test.mjs).
A missing history alone cannot distinguish them.
