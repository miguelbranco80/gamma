# Did the update fail or the read?

17 December 2026

In [the museum trial](../04-bench/auto-holdout/museum/README.md) a high reading commits, then the card cannot be displayed. The comparison already kept the outstanding work separate from the broken view. The short report still described a “replayed decision” failure immediately after reporting a successful commit.

Preserve the view name at the point of the exception. Reproduction must now match the stage, the view, the exception type and the message. That includes attempts with executable rules enabled. When the SQLite read report already names the same failure, use the space for the comparison. When only the execution replay has it, say which read failed. The [comparison](../compiler/bin/model/compare.mjs) also marks a failed read explicitly. A valid application record can itself have fields called `failed` and `message`.

The [196 SQLite comparisons](../04-bench/automatic/compare-reads.mjs) still agree with observed behavior. The [short report test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/brief.test.mjs) includes both directions, two different failures and a value that resembles an error. A change in the loan reminder now shows 14 days to 7 days. Even one extra millisecond prevents that abbreviation.
