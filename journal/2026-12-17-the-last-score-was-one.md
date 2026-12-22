# How does adding one break the review?

17 December 2026

The conference desk accepts scores from 1 to 5. In [one edited handler](../04-bench/auto-holdout/fresh/conference/variants.mjs), even an ineligible review overwrites the first score. A second report from the same person replaces 1 with 9007199254740991. A different reviewer gives 1. Adding the two exceeds the safe integer range.

We had the inputs in the full evidence. The short report showed just the last 1. The [new control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/brief.test.mjs) parses the four printed steps and starts another SQLite instance. That instance stores the replacement score, rejects the addition and keeps the earlier state. Changing only the replacement to 0 permits the final decision. Zero also fails the conference rules.

This distinction matters when scoring one-file reviews. The original mistake was overwriting a score. The check demonstrated one consequence without deciding whose score should count. Correct arithmetic alone would still let this handler replace a good score with a bad one.

The [summary](../compiler/bin/model/brief.mjs) can show up to four confirmed steps. Repeated calls keep their order. A long trace can be omitted, with an explicit warning. The search and the verdict are unchanged.
