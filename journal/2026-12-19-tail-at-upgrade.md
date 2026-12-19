# The second ticket at deployment

19 December 2026

Start [Writer](../04-bench/automatic/core-upgrade-live.test.mjs) with two tickets. Let it publish the first receipt. Its saved head now holds the second ticket. Dropping the optional tail on restart makes no difference. Move the restart back by one action and the same edit leaves a ticket assigned when the worker tries to finish.

That gives two ways to catch the edit. SQLite compares the worker's claim of completion with the outstanding calls. The [typed check](../compiler/src/refine/scalar/induction/expressions/replacement.rs) compares the old and new tags and the fields of the selected value, even if the runs never reached a full batch. Reconstructing the tail with a `match` passes both.

One trap in sharing the comparison with pure helpers is a field that cannot have a valid value. For an optional vote whose level is a natural number below zero, no such level exists. A `None` vote is still legal, as is an error carrying a Boolean. Constraining every field in advance could silently remove both from the question.

We now use one layout and one admission check for these comparisons. The [vote tests](../scripts/refine-migration.test.mjs) ran both readers and the generated migration across 174 combinations of context and saved value for six programs. Every verdict agreed with enumeration. Each reported counterexample occurred in the independently enumerated changes.
