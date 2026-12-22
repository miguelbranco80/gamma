# Which arithmetic belongs to us?

A service quotes a price. The receiver checks `120 / (price - cases) > 0`. The old calculation check already caught the zero denominator. When I replaced the long review driver, the first smaller version printed `ANALYZED`. The [regression test](../04-bench/automatic/guard-calculations.test.mjs) had a concrete offer of five for five cases. Treating the provider as an external boundary had also excused our arithmetic.

The [exchange observer](../compiler/bin/core/exchange.mjs) now takes every send in the decision graph, binds the issued arguments and quantifies over typed replies. At each receiver rule it checks definedness after the preceding rules accept. The service may still answer with a value the rule rejects. In the other direction, dividing 120 by a positive number is safe, but an integer quotient of zero can violate the business rule.

[Review and CI](../compiler/bin/core/owner.mjs) now select the same program declarations. The unguarded calculation blocks both, even when the executable example only starts the program. Adding the short-circuit check passes both. The bounded verifier independently replays the concrete offer. The new core reports a possible failure when it lacks that replay.

There are real losses. [View correspondence](../04-bench/automatic/view-source.test.mjs) can succeed for a gross and fee whose difference overflows on display. The independent executable test catches it. The smaller review no longer has the old sampler for this case.
