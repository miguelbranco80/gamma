# Squaring a time difference

16 December 2026

The caption desk has a surprisingly good example of where putting more detail into a type declaration might cost the reader time. The helper accepts an integer shift. The two cue positions are already bounded to one day each. Changing the comparison to square the shift introduces an overflow on general integers, yet the program can never supply one large enough.

[The compiler](../compiler/src/refine/scalar/reactions.rs) now checks this use under the selected match arm. An unchanged test outside the solver contributes no assumptions. Only calls whose arguments and computations were checked can use the replacement. A remaining call elsewhere, including a call in an executable guard, prevents that proof. The [sensor controls](../04-bench/automatic/refine-cases.test.mjs) include a widened bound that actually fails at runtime.

We obtained proofs for all eight intended rewrites in both directions. [The independent driver](../04-bench/auto-holdout/field/refine.mjs) reruns the eight scalar solver scripts. Each had a nonempty domain and no possible disagreement or calculation failure. None of the 22 known observable changes got a proof in either direction.

These are decisions made from a fresh start, including executable enforcement. A caller invoking an exported helper on its own still needs an answer about the full input type.
