# Which calculation actually ran?

16 December 2026

A missing optional value does not run the calculation in the other arm. A discarded argument to a function does run. In both cases we need the value that comes out and the conditions that let the program get that far.

The [expression check](../compiler/src/refine/scalar/induction/expressions.rs) follows both through supported local and imported functions. The [finite exercise](../04-bench/automatic/pure-match-audit.mjs) checked 3,744 fresh SQLite starts, including 612 rejected ones. I also repeated 89,093 sampled decisions on the same 22 stripped programs against their earlier source models. All matched.

A more interesting result was one more open question. In the scheduler, matching an optional duration to choose a retry window is safe. The next line adds the window to the current time. The compiler can now follow that addition far enough to see the risk. Try the largest duration at clock zero and startup works. Change the clock to one millisecond and it fails without committing a row.

This was invisible in a fresh-start search that always set the clock to zero. A time limit on the length of a test should not dictate when the test can begin.
