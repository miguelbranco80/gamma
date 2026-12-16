# What happened to the seven?

16 December 2026

Send a one, a seven, then a three to the [submission program](../04-bench/auto-holdout/fresh/conference/app.gamma). The seven is above the scale. After the first score the caller sees “Under review”. After the seven the caller still sees “Under review”. Only after the third submission does the caller learn whether the invalid input replaced a valid one. The two answers are “Declined” and “Oral”.

This is an instance where checking the public response immediately after a rejected input told us too little. The [replay](../04-bench/automatic/caller-values.test.mjs) reopens the store after each decision. The search used the code and values it could generate, without a table saying which papers ought to be accepted.

We [reran all 25 pairs](../04-bench/auto-holdout/fresh/README.md#second-reading-at-620c6b0) at the same settings. Seven accepted controls now qualified for the equivalence gate and every other case had an example with different behavior. The [first results](../04-bench/auto-holdout/fresh/first.json) still count. The examples were familiar by the time we did this.

Every one-file review completed, including the program that overwrote the first score. That is a separate problem. Which values must the stored report retain through each later decision?
