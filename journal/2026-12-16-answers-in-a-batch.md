# Two answers for B can clear both loans

16 December 2026

The [library](../04-bench/auto-holdout/subjects.mjs) can have two returns outstanding. If the first answer is about loan B, the program still closes A and cancels A's attempt. It then issues B again. Two answers about B produce the same “All clear” as one answer for each loan.

The ordinary control model refuses that shape. It cannot use a count in place of the ordered requests. If A times out, the pending bodies can be B and A. If B times out, they can be A and A.

For one concrete launch, a [separate check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/write-batches.mjs) now follows every live slot and payload-free reply through the generated decisions. It keeps track of which distinct request bodies have received an ordinary answer. Both histories must run again on SQLite. A three-label [loading example](../04-bench/automatic/crates.gamma) reached 19 distinct images and 87 reply choices. A changed timeout successor left the count and state tag alone but broke the TLC comparison. An independent recipient also logged which labels it recorded.

The [short review](../compiler/bin/model/brief.mjs) names the missing reply and the value closed. A cancelled operation could already have happened. A paired run says what this program accepts. It supplies neither the intended business rule nor a general proof about arbitrary starts.
