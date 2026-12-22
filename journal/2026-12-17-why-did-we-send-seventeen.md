# Why did the worker send revision 17?

17 December 2026

A worker can copy exactly what it has saved and still send the
wrong record. An early scan changed the inspected revision from 4
to 17. Another scan matched. The adapter received 17.

[Keep the original offer](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/offered-record-proof.mjs)
in the proof alone. Update it on a later successful inspection or
forget it on refusal. For each write check that there is such an
offer and ask which fields must agree. That works through arbitrary
successful decisions including deferred replay. No application code
changed.

A missing equality might be an unreachable path. Our independent
reviewer put a different send on the timer, on cancellation, behind
a particular job and behind a quantity of exactly three. Ordinary
positive examples missed all four. [Work back](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/offered-record-search.mjs)
from the send to inputs that let a field differ, then check the real
worker. [The five edits](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/offered-record.test.mjs)
including the failed scan all gave concrete differences. We also
replayed two successful inspections and tested refusal after a
previous offer.

All 17 crew programs and all 28 depot versions preserved the records
they offered. An [independent audit](../04-bench/auto-holdout/audit-records.mjs)
confirmed 672 comparisons in 112 depot runs. Those include incorrect
offers. This answers whether the request preserved what was offered.
Choosing which constraints belong in that offer remains a different
question.
