# Admission before induction

19 December 2026

The first implementation decision was to reuse the checked decisions, their symbolic evaluator and the existing candidate elimination loop. I separated the [final edge check](../compiler/bin/core/proof.mjs) from search. It has no requirement that a start must be satisfiable. That was the failure in the [earlier experiment](2026-12-19-a-fact-is-not-a-result.md).

The first test failed immediately. Multiplication in `211 * 19` was available when asking about valid launch arguments and missing when projecting an event. The evaluator has a restricted predicate mode and a mode for running validators. The [new boundary information](../compiler/src/refine/scalar/induction/validators.rs) uses the latter. It records validation of immutable context, initializer arguments and freshly admitted caller events. A fact about saved data has to survive induction.

On the [fixed cases](../04-bench/automatic/core-cases.mjs), all twelve safe divisions were proved. The twelve faulty variants still admitted a failing calculation in the abstraction. All four spellings of each kiln decision agreed. The four stay variants separately excluded successful departure from Cooling. The timer still has a clock condition. These are proof results before replay.

On the first run Writer lost the numeric bounds inside its optional second item. Generating hypotheses guarded by the enclosing constructor let the same induction recover them. This test concerns calculation safety. A worker could still return the wrong receipt with every calculation in range.
