# The extra minute

18 December 2026

The first short review of the observatory's duration change
suggested varying the proposal code. It is easy to see how.
With exactly the requested duration, the direct answer is already
rejected. Give the grant a different proposal code and only the
lookup changes its mind. Both handlers still check that code.

I wanted the [short report](../04-bench/automatic/night-plan/README.md#can-a-reviewer-see-the-exact-boundary)
to explain the extra minute. It now starts with the rule on
the direct path and both routes scheduling two minutes. Change
only two to one. The direct answer becomes Contact the desk.
The lookup still schedules the slot. The generated example uses
a minimum of one minute. The independent test used thirteen.
The strict comparison explains both.

We changed what we print for a single program. The longer review
still includes the other observations. The shorter one keeps the
proved requirement with its example, checks files saved with the
report, and leaves out an unrelated mismatch on that same exit.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/night-plan/review.test.mjs) start
from an isolated source. They check the first four lines, remove
a solver script and change the recorded comparison. A proof of the
entry condition says nothing about which duration the observatory
actually wants.
