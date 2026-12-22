# When does a direct reservation survive lookup?

18 December 2026

We know the scheduler can accept a receipt after lookup while rejecting it on the direct path. Is the opposite possible? There may be millions of combinations of minutes, guiding, catalog and filter. Replaying a few more allocations could leave us guessing.

For [the duration edit](../04-bench/automatic/night-plan/README.md#can-a-reviewer-see-the-exact-boundary), every direct “Scheduled” survives lookup. That follows from checked decisions, assuming the same start and receipt and that both paths commit and return a view. The lookup can happen later. The four runs above this line in `--brief` disprove the converse. The filter and guiding edits give the same direction. All three hold on timeout and reopening.

I also ran the [public comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-views.mjs) on the original and the other three edits. All four have equal displays. One has stopped checking the proposal code. Another sends the wrong filter. A proof that two handlers agree is a useful constraint on a future rewrite. It leaves both of these bugs alive.

The integration checks every selected committed pair, including controls, against all conclusions. A contradictory observation fails review. Changing the proof, source checks, displayed value or recorded restart hides the claim. The CLI tests include two opposite decisions that use exactly the same words on the sign.
