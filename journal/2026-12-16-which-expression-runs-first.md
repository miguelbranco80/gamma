# Which expression runs first?

16 December 2026

The [previous comparison](2026-12-16-same-first-error.md) left 23 matching pairs of programs open. Several had a simple explanation. A division can fail while calculating its numerator, before it ever tries to divide. A function can reject an argument even if it never uses that parameter.

The [order check](../compiler/src/refine/scalar/records/order.rs) now follows the first expression that has to run. It can be an operand, a condition, an argument or a local variable. There is a wrinkle in that argument case. The runtime evaluates *all* the arguments before validating parameter one. An error in argument two can still win. A separate comparison lets two calls to the same helper reject the same result at the same named path.

We ran both versions of [253 pairs](../04-bench/automatic/refine-error-matrix.mjs) through their generated SQLite clients. All 61 pairs with matching observations have proofs, up from 38. None of the 192 observed differences got one. The [controls](../04-bench/automatic/refine-first-errors.test.mjs) also include two identical failures hidden inside a conditional. That comparison stays open. The proof only follows unconditional expressions, and it treats the arguments to each helper as independent. Both restrictions can leave a safe edit unresolved.
