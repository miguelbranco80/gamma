# The last reply before upgrade

16 December 2026

The [interrupted payment](2026-12-16-stopped-or-paying.md) became harder when I changed the decision to depend on a score. Three ordinary interruption samples all missed the difference. Z3 had already identified the exact score of 73,125. The tool still had zero old checkpoints for that assignment because the replay required a single pending command.

We can use a pair for the last decision before deployment. Predict both claims from the pending rows, let the actual runner hand them off and compare every field. One answer must commit and leave the other claim outstanding. The old and new releases then see the same remaining answer. The [new example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-if-one-rare-reply-changes-the-upgrade) changed from stopped to paying, with an ordinary rebuild reproducing the difference.

Across eight variants with different claim orders, two gave that change, two changed only private state on the tried paths and four refused the needed score. A separate edit to the confirmation worker changed the generation and prevented the result from counting. We still cannot extrapolate this case to a longer interruption with other decisions in between.
