# Which comparison does the program offer?

17 December 2026

A program can look up two subtitle files using one identifier. That can be suspicious even when we have no general rule that two identifiers must be different. A provider can offer two tracks from one file. Another program can move six crates against an order for five. Its author could describe five as a target. The previous implementation helps with both questions.

We [listed all 96 edits](../04-bench/auto-holdout/cases.md) that the original authors called mistakes and Gamma analyzed at `2fd36b2`. We kept that judgment separate from the compiler verdict, then asked which observations we could reproduce without showing the checker an earlier program. We recorded each earlier file hash and status and tested membership against the ten comparisons at `7ae90e8`. Forty-five examples cover 42 edits. A program can supply more than one.

The remaining 54 deserve individual attention. Seven in the first group had other useful evidence. A [second driver](../04-bench/auto-holdout/case-replays.mjs) supplied nineteen independent executions of six cases and their controls. A [clock experiment](../04-bench/auto-holdout/dispatch/clock-oracle.mjs) covered the last. This exercise exposed two traps in our scoring. Examples can already exist elsewhere in a report, and a successful example can answer a smaller question than the reader asked.

Use the inventory to choose experiments. It is retrospective, and we saw earlier versions and labels while writing it.
