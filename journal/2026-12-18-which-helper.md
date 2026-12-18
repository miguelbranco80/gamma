# Which helper did we call?

18 December 2026

The first [comparison](2026-12-18-one-integer-disagrees.md) stopped at a function call. Moving a plain condition into a helper could take a handler outside the check. This gave a strong incentive to inline code for the verifier.

[Evaluate a helper](../compiler/bin/model/guard-reference.mjs) in a fresh scope. Evaluate each argument in the caller, including an argument the body never uses. Check the parameter and return domains. Resolve the next call inside the defining module. A new test gives the caller and its library opposite meanings for `before`. Both inputs have the same type and the caller deliberately passes them in reverse order. Three actual SQLite starts agreed with the clean comparison. An extra swap in the test failed.

For [Tint](../04-bench/tint/tint.gamma), the maximum of two readings travels through a local record before another conditional uses it. Switching which equal reading wins passed. Taking the smaller reading failed. This is why we compare decisions instead of requiring identical expression trees.

We checked 79 of 106 branching handlers in the 61 programs and 393 of 540 in the historical plans. The initial counts were 58 and 249. All remaining handlers in this pool have optional values or named alternatives. Their inactive fields present a real trap. A missing optional quantity cannot be required to satisfy the lower bound for a present one.
