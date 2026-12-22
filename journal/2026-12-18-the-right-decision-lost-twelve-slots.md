# The right decision lost twelve slots

18 December 2026

A new reader froze the [observatory problem](../04-bench/automatic/night-plan/expectations.md),
a reference, six edits and the expected results before running review.
We reproduced the seven inputs byte for byte from the stored reference
and [edits](../04-bench/automatic/night-plan/variants.mjs).

One change sent the catalogue identifier M101 as the optical filter.
Every honest decision about the resulting grant was correct. Twelve
usable slots were lost. Another change required *more* than the requested
duration when a grant arrived immediately and *at least* that duration
when the same grant was looked up. Thirteen minutes was sometimes
enough. The old short message highlighted a changed proposal code.
That was a true example in a context where one route already refused
the allocation for another reason.

The [worker](../04-bench/automatic/night-plan/oracle.mjs) ran 231 histories,
including 77 process exits after the adapter recorded its call. The
separate database exposed a more serious limit. An adapter stored OIII
and reported Ha. Twenty of 21 runs displayed Scheduled. The remaining
refusal was an accident of the duration bug.

The [receipt test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/night-plan/compare.test.mjs)
caught two route differences blind. After generalizing from one field to
conditions involving two, it also caught the missing guiding requirement.
The edit that dropped the request code on both routes needs a different
test entirely. An uneventful replay alone supplies no guarantee.
