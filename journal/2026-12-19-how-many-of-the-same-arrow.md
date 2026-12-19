# How many times did the same transition occur?

19 December 2026

I added two ordinary observations to Writer. One recorded uncertainty on a write and one tried to rule out timeouts on a watch. The joint check stopped on an unexpected TLC action. I expected the observations to affect which property survived. I didn't expect them to prevent a comparison of the two graphs.

A worker's final decision forgets its private state at retirement. A declined proposal can also leave precisely the same queue and participants as another declined proposal. A single labelled transition can therefore have multiple derivations. The [product search](../compiler/bin/core/linked.mjs) already retained alternative publications for replay. It counted one edge per source, destination and action, while TLC wrote a line per derivation.

In the refined example there were 6,114 states, 27,837 distinct transitions and 29,133 emitted occurrences. Of the 1,296 additional occurrences, 620 involved alternate publications. The others were refusals. Both enumerations now agree down to the individual counts.

Converting both lists to sets would have lost a useful test. The [regression](../04-bench/automatic/core-linked.test.mjs) removes one copy of a repeated line, then adds one. Both changes have to fail while the set of transitions stays identical. Fairness still concerns the enabled action. An extra derivation gives it no extra weight.
