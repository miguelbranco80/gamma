# One return, two constructors

16 December 2026

Moving a conditional from the handler into its return expression made the receipt comparison give up. That is a poor incentive. The writer might choose the longer form solely to get a green result.

[The receipt projection](../compiler/src/refine/scalar/induction/returns.rs) can now split a result expression into its possible constructors. It keeps the test leading to each arm, and counts each path against the existing route limit. It cannot keep the branches it likes and forget the rest. An unknown constructor or guard leaves the expression unsupported. This is a check on successful decisions, with no assertion about what an adapter can promise.

In a [stamp test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-variants.test.mjs) we changed a hidden constructor only for receipt 409633. The proof stayed open and a solver proposal reproduced the different terminal values on SQLite. In a separate control the database changes the selected tag behind a constant view. The stored state then fails to match the generated decision, even though the string seen by callers would still match.

This still leaves a common case where the value is known but several strings are combined when printing it.
