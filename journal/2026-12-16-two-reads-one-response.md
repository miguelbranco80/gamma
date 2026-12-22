# Reading one answer twice

16 December 2026

A [seat check](../04-bench/policy-preservation.test.mjs) tests availability twice before proceeding. In the ordinary model, the answer could be true on the first read and false on the second. The owner's policy observed the bit and eliminated this contradictory choice. Our preservation check correctly refused to call those models equivalent.

It is better to settle the input when the decision receives it. The [selection pass](../compiler/src/codegen_tla/reply_inputs.rs) already knew how to recognize a saved answer that would affect a later guard. It now also follows a unique field used immediately. The old 19 states remain. Nine edges disappear. Both observed and ordinary models follow the same choice with both fairness groups intact.

We kept the negative control. A second independent field in the handler makes the selection ambiguous. The more precise policy still fails if it silently removes an ordinary choice. Other [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/direct-replies.test.mjs) change one field or invert a branch. SQLite reproduces the genuine stop. Changing only the emitted relation breaks the independent comparison.
