# Reuse the premise

17 December 2026

The first radio comparison spent much of its time deciding which
guesses to discard. At one point 351 surviving candidates appeared
in the premises for 619 further questions. A zero-argument SMT
definition expanded again on each use.

[Shorten the premise](../compiler/bin/model/induction.mjs) when a
stronger fact already implies a weaker one. Share it through a fresh
Boolean constrained equal to the complete condition. Keep every question
about the weaker facts. The [twelve-place window](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/induction.test.mjs)
shows why. The strongest bound can fail in a different place on every
round. Its weaker neighbour can still be an invariant. A second
solver run checked the final proofs and a SQLite trace reached the
exceptional exit after the cap changed.

On this shared host a single before and after sweep of source induction
over seventeen mix desk versions took 170 and 31 seconds. Median time
fell from 9.35 to 1.78 seconds. The number of unanswered guesses fell
from 6,034 to zero. Fifteen state facts made it through the independent
check. Seventeen unrelated programs kept identical reports, including
372 facts. All 68 certificates ran again. Timings vary with load.

This does not exhaust the space of useful guesses. The broad induction
model can still feed a zero-length feature into a split, although the
wire protocol requires at least twelve seconds. A separate checked
decision may use that additional premise. Keep the two scopes visible.
