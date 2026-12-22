# What an approval keeps

16 December 2026

One imported approval helper accounted for both unsupported destinations in our new inventory. It compares a supplied string with one assembled from several inputs. On success, the helper builds a token. The bank request and saved state each copy the epoch inside that token.

We can check the epoch without knowing which signatures pass. [The evaluator](../compiler/src/refine/scalar/induction/expressions.rs) lets the comparison see an arbitrary result for the joined text. Once the success case is chosen, the epoch still comes from the input and is positive. A mutation returning a disallowed epoch is caught. A [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluation-projections.test.mjs) deliberately admits a wrong signature to the abstraction. That keeps us honest about what this proof used.

This also gave us two ways to explain the epoch in a direct write. A scalar proof and an independent trace of the current input agreed. Our first report dropped the explanation of which input was used when both methods succeeded. A regression caught this. The report keeps that evidence.

Of the 330 listed checks, 301 now have an unconditional result of safety. The guard's string-length premise remains.
