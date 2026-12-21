# Checking an arbitrary iteration

The [search](../04-bench/exp18-prototype/search.gamma) agreed with a linear scan on 21,021 short cases. That did little to answer the important question. If I replace `lo = mid + 1` with `lo = mid`, the partition can still be true and the loop can run forever.

I kept an integer measure next to the invariant. The [proof](../compiler/bin/core/loops.mjs) gives the loop fresh locals satisfying the invariant and follows one iteration in statement order. The measure has to be nonnegative on entry to the body and smaller on return. The broken step left that obligation unproved. Changing the tie rule instead broke preservation. A bad index in an assertion matters too, even though the assertion never runs.

The original passed all seven groups and reproduced its archive. All eleven edits stopped verification. Some quantified questions on broken programs exhausted the solver budget. The gate keeps those open. An open question does not identify a real counterexample.

The [executable controls](../04-bench/exp18-prototype/search.mjs) also exposed a cost worth keeping visible. The entry snapshot and sortedness validation scan the input. A logarithmic inner loop does not give a logarithmic public call. The current scope is a standalone function over immutable inputs.
