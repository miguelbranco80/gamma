# Which other payments are stuck?

16 December 2026

The [split-payment test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-classes.test.mjs) gives the caller a way to recheck an uncertain payment. The caller's amount has to equal the rest of the payment. One cent cannot be split that way. A proof about that single ticket misses the pattern. Once idle in `NeedsReview`, **any odd amount** is stuck.

The [second proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/caller-classes.mjs) starts from a real guarded history. It tries to weaken the original conditions without admitting a way out, including a change to stored values that enables a later exit. One additional typed value is necessary. Reachability of that second value is separate. In the image-copy example the format type permits an empty string. The current recipe only chooses PNG and JPEG.

I reran [11 divisions and 125 adjustment tables](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-classes-matrix.mjs) against independent execution. All 11,025 starts and 40,040 events agreed with the expectations. Some callers escaped only after four calls. All 211 proof files replayed with the expected 825 answers.

The original fact is still available when the larger conjecture fails. Neither result requires the user to describe the class of stuck orders.
