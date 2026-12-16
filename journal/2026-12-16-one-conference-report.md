# The second reviewer never arrived

16 December 2026

What did a new application tell us that the [forty familiar cases](../04-bench/auto-holdout/README.md) could no longer tell us? An automatic comparison can stop every bad edit and still leave the maintainer with little help.

We froze `c476f67` before seeing two new examples. The [warehouse](../04-bench/auto-holdout/fresh/warehouse/README.md) needs two people to agree on a stock count. The [conference](../04-bench/auto-holdout/fresh/conference/README.md) also needs two people. Both should be able to disagree. The second case demands combinations of scores, eligibility and expertise. The verifier sampled each field separately. Even after a hundred decisions it missed a valid path from the first review to any conference decision on several comparisons.

Across both applications the [comparison](../04-bench/auto-holdout/fresh/README.md) distinguished ten of sixteen faults and one of two intentional changes. The rest were unverified. Both unchanged versions passed. All five equivalent edits stopped too.

We have a new reason to keep the independent examples. Generated data can miss every interesting outcome in a short, ordinary program. A report needs to tell the reader that, even when the search finishes comfortably within its budget.
