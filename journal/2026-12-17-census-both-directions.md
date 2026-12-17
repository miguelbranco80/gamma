# How many census edits can the release check settle?

17 December 2026

The [census exercise](../04-bench/field-trial/README.md) first asked
what a reader could decide from one file and the owner's instructions.
The maintenance question gives Gamma a different starting point. It has
yesterday's program and today's edit, without the owner's instructions.

I ran the [sealed histories](../04-bench/field-trial/replay.mjs) again.
The 736 SQLite histories cover 21 builds and two host controls. I then
ran [both comparisons](../04-bench/field-trial/compare.mjs) in both
directions at `2fd36b2`. All twelve matching directions have fresh
equivalence proofs. Previously the survey and species lookup kept two
of them open. On the other 28, `refine` declined to certify the change.
That alone would have told us very little. The full review also found
a replayed difference on every one of those directions.

Why only 27 `changed` verdicts? Reversing an edit to `Stop` removes a
handler. The release also fails the upgrade check and `incompatible`
takes precedence. The replay is still available.

These edits had already informed the research. This is a regression
result on known cases. The owner still determines whether the intended
count was the lower of the two readings. Both versions could choose a
wrong rule and agree perfectly.
