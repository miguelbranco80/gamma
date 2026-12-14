# The missing cent

The [Lean counterexample](../04-bench/exp4-payments/proof/Overflow.lean.in) made an out-of-range intermediate visible even though the final amount was correct. Could that actually lose money while leaving a valid `Cents` result?

I inserted `((gross * 1000000 + 1) - gross * 1000000) - 1` into the net calculation. With exact arithmetic this adds zero. At 10,001 cents the TypeScript binding returned the usual 9,901. At a trillion cents it returned 989,999,999,999. The extra unit disappeared at the large intermediate. The final answer passed the generated refinement check.

This argues for an explicit executable integer range. The [arithmetic helper](../runtime/src/arithmetic.ts) checks each numeric operand, applies the operator and checks its result. Truncating division still uses integers. The [runtime tests](../runtime/tests/arithmetic.test.ts) compare the boundary cases with independent arbitrary-precision results. A deadline can also overflow when adding a valid delay to the current instant. A timer or lease outside the range now aborts the transaction.

Checking each intermediate makes some mathematically equivalent rewrites operationally different. That is intentional for the present numeric representation. The proof obligation includes those bounds. If a future backend offers unbounded integers, it will need a separate account of what fits at serialization and integration boundaries.
