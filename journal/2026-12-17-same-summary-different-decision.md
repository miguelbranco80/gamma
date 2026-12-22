# How often did Gamma know more than it printed?

17 December 2026

A transfer should stop when it goes nowhere. Change the check so that the transfer must also have impossible quantity bounds before it stops. The [supply example](../04-bench/auto-holdout/supply/README.md) had a checked startup condition on each version. The short output was identical.

We repeated the [eight suites](../04-bench/auto-holdout/README.md#where-two-short-reports-say-the-same-thing) at `6039b84`. The 460 verdicts matched `f5c527b`. The new [scorer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/overlap.mjs) joins each edit to its original source by hash and checks complete text for equality. We added it to the archived build and verified the rest of the score still matched exactly.

Of 104 known faults, 25 shared a short report with the original. All 25 changed a checked expression for the same question, most often a caller decision. The most important control is a rewrite. Fifteen good edits also changed a checked expression behind identical reports. An algebraic rewrite can change the formula while preserving every answer.

This suggests a specific experiment. Put the decision, its saved values and the visible answer together. Give the result to independent readers with an application's requirements. See whether they distinguish mistakes from rewrites without the earlier program. The old cases helped choose that format, so they cannot settle the question by themselves.
