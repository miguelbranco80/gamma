# The whole selected quote

16 December 2026

A shop either offers a quote or it doesn't. When the desk picks an offer we care about all of it. Comparing a price or a Boolean alone would miss a changed ticket. The [print desk](../04-bench/auto-holdout/dispatch/dispatch.gamma) already says which fields travel together.

We reused the compiler's checked expression evaluator with a stricter exit rule. Account for every field or decline the comparison. Check the input domain is inhabited. Check that neither computation fails on that domain and that the two results agree. For an optional value we compare its tag first and the payload only when it exists. A request with no offer can be valid even if no legal offer could ever be constructed.

The [controls](../04-bench/automatic/refine-structured.test.mjs) change the tie, omit a field, shadow a value or pass an argument that fails before a call. A result comparison must also respect eager evaluation.

The original exercise proved one of six refactors. After this change four pass in both directions. We replayed six saved solver queries and neither direction of the 16 behavioral edits was accepted. Two conditional handlers still need a way to compare the whole decision, including whether a timer and outstanding reads are preserved.
