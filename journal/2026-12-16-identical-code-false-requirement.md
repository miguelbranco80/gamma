# The same code can fail a new requirement

16 December 2026

An independent reading found a [one-line counterexample](../04-bench/automatic/declared.test.mjs) to the way we presented a comparison. Take payout and add an invariant saying that a paid instance is also paying. When the bank answers, the instance enters Paid. The invariant is false. The two executables are nevertheless identical. We used to print PRESERVED.

The correction keeps two questions separate. The [automatic model](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-if-the-code-stays-the-same-and-the-contract-changes) still ignores the contract. We want to know what implementation alone can establish. The last file now also gets the ordinary bounded check of its embedded claims. On this example the overall verdict is FAILED. The evidence contains both the counterexample and the valid proof of equivalent fresh decisions.

Running just the new claims would have left a loophole. Deleting a requirement or weakening it under the same name can make them all pass. We compare [the parsed formulas and assumptions](../compiler/src/verify/declared.rs) too. A logically harmless edit can require human review. Moving a formula or reformatting it does not.

We checked all 22 originals. Fifteen supplied static claims, comprising 30 invariants or liveness clauses and five reachability requests. The seven others still got an implementation review. External owner files remain separate. A check of embedded requirements cannot establish that the person changing the code retained the right business goal.
