# Which cuts count as valid inputs?

16 December 2026

Two of the [radio desk rewrites](../04-bench/auto-holdout/radio/README.md) looked straightforward. One expressed daytime eligibility by excluding the prohibited combination. The other moved three seconds from one side of the fit comparison to the other. The previous proof stopped when it saw a record parameter, even though the helper returned one Boolean.

We already know what the executable entry to a local helper guarantees. The generated code validates the input record. We can [use that fact](../compiler/src/refine/scalar/records.rs) and check each scalar member, retaining even the members the calculation ignores. That last detail matters. Adding an unused field with an empty domain can make an equivalence claim vacuous. The proof needs an admitted input.

Both changes now prove in both directions. None of the eight known errors or three policy changes received a proof. Another refactor that moved a calculation earlier still had no result at this stage. The [invoice controls](../04-bench/automatic/refine-cases.test.mjs) changed a tax, a product, an unused division and the result validator. All prevented proof. This step required no changes to the programming language.
