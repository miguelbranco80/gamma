# Both backends swapped the floors

18 December 2026

A delivery has a pickup floor and a dropoff floor, both integers. In a temporary compiler an independent experiment changed named arguments to follow position. A call written with the destination first now switches the two floors. The [control](../04-bench/automatic/decision-translation.test.mjs) reproduces it from the compiler sources.

Without the new check, the solver agreed with every formula in the proposed opening rule, and fresh SQLite execution agreed with the solver. Both consumed the same incorrectly associated arguments. The separate inventory agreed too. With equal floor numbers even the independent expected result passes. With floors 7 and 12 the wrong request is obvious. We found no such swap in the unmodified compiler.

The [new check](../compiler/src/decision/validate.rs) walks the typed source and the resulting decisions together. Expressions and declarations are borrowed. That makes it possible to ask whether a backend received the exact occurrence the source specified. The check also covers timers, branch direction, close positions and argument refinements. It works on ordinary programs without a new declaration.

Locally all 99 regular compiler tests and both separate mutation tests passed. The original and new CLI produced the same results on 65 tracked files for check, explain and the two decision exports, ignoring elapsed time in check. Four files do not provide a machine for those exports.

An operator changed only in a solver export is a different fault. The tree can still be correct. We also reproduced that case at equality on a strict threshold. It needs an independent check of the expression's meaning.
