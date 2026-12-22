# Which reply does the service owe?

Making the [whole owner contract](../04-bench/exp2-payout/payout.gamma) mandatory produced two failing progress checks. The earlier pinned settlement check still passed. The scheduler could keep answering cancellation with timeouts. Payout had two explicit commitments to eventual cancellation success, and the detailed model only interpreted fairness of a local answer.

Putting weak fairness on the final handoff would still allow the bad cycle. Each retry goes through a period when no reply can be delivered. The obligation concerns the same handler across replacements. In the [generated model](../compiler/bin/core/Core.tla.in), eligibility must lapse infinitely often at committed boundaries or a matching published reply must recur. The [graph check](../compiler/bin/core/fair.mjs) independently checks the recurring states and edges.

With monotone clock samples the 345-state Payout graph still admits the original cancellation loops. With both service commitments all four declared progress properties hold in that graph. I removed the two declarations separately and reran TLC. Each edit restored a cancellation counterexample. The [regression](../04-bench/automatic/core-temporal.test.mjs) also removes each premise independently in the graph check.

This is evidence about the finite model under an explicit environment contract. No observation here establishes that a bank or a cancellation provider honors that contract.
