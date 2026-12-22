# Do two failing calls really get different inputs?

17 December 2026

In a comparison of two helper calls an agent can name the right hand side first. If both helpers can fail, the move can change which error the caller receives. Our last [unresolved pair](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-those-two-errors-happen-together) looked easy. Two calls to the same helper reject negative results at the same path. SQLite reports the same protocol error for zero and one. But the rejected results are −2 and −1. The proof checks those values too. We kept that stronger question.

We had missed a different distinction. Both calls can read the very same input, possibly through different local names or a containing record. One solver variable per original read also avoids asking the replay to find two independent values in one input. The shared version now proves for the whole `Nat` domain. For nested helpers the proof follows evaluation of every argument before it checks any parameter. Body and result validation come later.

The [new matrix](../04-bench/automatic/refine-nested-matrix.mjs) uses 16 small bodies with independently calculated answers and actual generated clients. Of 136 pairs the checker proved 32 equivalent with independent arguments and 62 with a shared argument. The other pairs really do change the first error. All 4,352 paired executions agreed with the table. The original independent `p - 2` case is still open. Calling it proved would require a different definition of what a refactor preserves.
