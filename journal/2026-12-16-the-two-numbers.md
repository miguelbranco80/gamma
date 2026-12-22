# The two numbers that got through

16 December 2026

The new [weighing example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/expression-replay.test.mjs) has a peculiar rule. Two submissions must add to 70,001. One of them must be 34,567. The code accepts the pair, then divides by the difference between the stored weight and 35,434. Forty sampled decisions looked fine.

I joined a step's inputs to the preceding assignments and [asked the solver](../compiler/bin/model/source-prefix.mjs) what would cause the calculation to fail. An ordinary SQLite runner accepted the initial value and first submission. The second caused division by zero. Another test checked rollback directly, then used a valid alternative to finish. This required no separate test data from the author. Reversing a guard, an impossible string condition and a prohibited service reply keep possible failures separate from confirmed ones.

A less contrived example came from the [existing comparison suite](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/review.test.mjs). An edit picked a different account when twice the amount equaled 24,690. We already caught the changed destination. The new check found another input that overflowed during multiplication. Both failures now have to reproduce. With an upper bound on the amount, only the destination still changes.

A separate display regression cost the full suite one failure. I had removed the explanation of how recovery groups examples. The [reader test](../04-bench/auto-holdout/readable.test.mjs) now passes again with that detail restored in `aad12b8`.
