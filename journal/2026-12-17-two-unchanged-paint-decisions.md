# Why did the outer test matter?

17 December 2026

Two paint-shop edits that passed every example came back `UNVERIFIED`. The code first checks the identifiers and calibration. Only then does it choose a destination and save the chip. One version swapped the inner branches and reversed the comparison. The other saved the meter's chip after testing that the codes matched.

An experiment reordered the *outer* tests too. Both proofs immediately succeeded. The [selector](../compiler/src/refine/scalar/reactions.rs) skipped a branching handler when its first test and top-level statement count stayed the same. It now looks inside pure branches for changed tests, bindings and commits. The proof still requires both sides to finish every reached calculation and agree on the entire committed result. Unrelated generated code and executable guards must still match.

All twenty [paint comparisons](../04-bench/tint/reading.md#two-unchanged-results) kept their verdicts except these two. Both directions now prove equal fresh behavior. Changing entry to a state still asks for review.

A separate [parcel experiment](../04-bench/automatic/refine-nested.test.mjs) checks four rewrites and seven controls in both directions, using SQLite and saved solver queries. A hidden optional zero, a changed threshold and a bad calculation each prevent the proof. No new language feature or owner annotation was needed.
