# A promise can fail after the first order

18 December 2026

Start an order with a limit of thirteen. An order for twelve closes normally. An order for thirteen enters `Holding(0)`. The only way to leave after a month requires dividing by that saved zero. The bounded control check saw a transition to `Closed`. The previous automatic check looked at `Draft`, which has two perfectly good exits.

We now separate two questions. The [prefix search](../compiler/bin/model/blocked-exit-prefix.mjs) asks for a history that reaches `Holding` and checks each step in SQLite. The [exit proof](../compiler/bin/model/blocked-exits.mjs) still asks whether **any** successful decision can leave it. A speculative step on hypothetical data gets no credit for reaching it.

The [controls](../04-bench/automatic/verify-reached-exits.test.mjs) cover a rare order, an alternate launch at forty, a timer and a live reply. A real escape through another handler prevents this result. If the ordinary workflow search actually reproduces the arithmetic failure, the earlier and more specific error wins.

This proof is conservative. A single successful way out from some saved value can leave other stuck values undetected. A short search can also fail to find the right entry.
