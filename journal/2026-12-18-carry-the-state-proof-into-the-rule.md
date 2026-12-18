# What survives a hundred edits to the order?

18 December 2026

A literal five-case order passed while the same order read from a saved field remained unresolved. The apparent problem was a denominator of zero. The underlying question was what we knew when the event arrived. Gamma had already proved a restriction on the saved order.

The [state check](../compiler/bin/model/induction.mjs) now reconstructs the earlier certificate on the corresponding decision plan. It must have the same state inventory, input declarations, solver answers and digest. The [request check](../compiler/bin/model/guard-calculation-source.mjs) gets the incoming facts for each issuing handler and tries again. This uses only facts about earlier successful steps. Assuming success of today's check would beg the question. The proof file names the induction it requires. A stale state exclusion leaves the issue open in the test.

To make the difference useful, the [experiment](../04-bench/automatic/guard-calculations.test.mjs) lets a caller change the order as often as desired. It starts with five and replaces the saved quantity when the new one is positive. Both review and strict verification pass. Starting with zero instead produces a failure on the first order. Accepting zero on edits produces an extra step in the failing trace. This is the kind of invariant the compiler can discover without asking the author for a theorem.
