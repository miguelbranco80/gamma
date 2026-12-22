# Two endpoints and no load

17 December 2026

An order for one to five crates is accepted and the depot starts counting. Can the worker ever receive an offer? Checking that the maximum is greater than the minimum answers a different question. The [program](../04-bench/auto-holdout/supply/app.gamma) only offers complete groups of six.

We can now [prove this obstruction](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-any-quantity-fit) from the source. First check the interval in every state used by the argument. Then check divisibility on every transition into those states. A constant in the source or an earlier proof about the outgoing request can suggest six. Neither is a premise. The proof also checks the proposed first multiple against the integer definition. A separate enumeration tries negative numbers, strict comparisons and short ranges at the safe integer limits.

Raising the maximum by one let the same inputs reach an offer. A control where the range includes twelve but the destination has only seven places made the distinction clear. Finding a multiple is a necessary condition. It does not promise a shipment.

Across the [earlier corpus](../04-bench/auto-holdout/README.md#run-all-eight-historical-suites), two faulty variants admit even an empty integer interval. All twenty-five depot variants accept ordered intervals without an eligible multiple. Six are controls. The observation tells a reader what can happen on the original too. Whether a depot should stop the caller earlier is a separate decision.
