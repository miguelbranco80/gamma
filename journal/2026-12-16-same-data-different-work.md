# Same data, different work

16 December 2026

The last two refactors rewrote a receipt decision and a redundant price check. Comparing the expressions in order did not help. In one case the two handlers didn't even ask the same number of questions.

The new [comparison](../compiler/src/refine/scalar/induction/expressions/replacement/commits.rs) asks what each handler commits. It checks every calculation on the paths where it runs. Then it pairs the leaves and asks whether a common input could make them disagree. A nonempty input domain is required. We still reject effects in the changed body. The rest of the generated program must match after substituting the common handler.

The important control was a [permit](../04-bench/automatic/refine-commits.test.mjs) with a pending read and a four-second alarm. Staying kept the read and the original alarm. Reentering with identical data cancelled the read and moved the alarm from 4,000 to 4,123 milliseconds. Explicit cancellation left the alarm at 4,000. Comparing data or even data plus time would have accepted one of the bad changes.

The [desk exercise](../04-bench/auto-holdout/dispatch/README.md#which-edits-preserve-every-fresh-decision) now checks twelve equivalences, ten saved solver obligations and 32 directions where a proof would be wrong. This concerns fresh starts. Changing old stored work remains a separate question.
