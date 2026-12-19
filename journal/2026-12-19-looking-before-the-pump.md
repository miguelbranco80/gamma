# Looking before the pump

19 December 2026

I initially sampled Payout's scheduler after each ordinary decision. The first five histories showed zero due alarms. Those histories included timer firings. The runner had consumed the evidence before I looked.

The [driver](../compiler/bin/model/scripted-run.mjs) now stops to look before the pump and at caller inputs, handoffs, releases and restarts. The [reader](../compiler/bin/core/eligibility.mjs) reconstructs recovery candidates, active deadlines and pending work directly from the rows. The adapter remembers which calls it is holding. On reopening, all the durable work must still be there. The new boot gets no inherited reservations.

Two checks changed how I read the result. In the [approval race](../04-bench/automatic/core-races.test.mjs), both histories see the same due deadline. The approval can still arrive before the pump. At the [station](../04-bench/automatic/core-runtime.test.mjs), two calls share a lease. One fails while the adapter holds the other. At the common deadline the alarm is due and only one request can be recovered. An idle answer on a launch with work waiting now fails review.

The Payout CI profile matched 462 snapshots across 22 histories. Writer and its callers matched 103 across 11. Seeing the same job at several snapshots counts several observations. These checks say what the host could do at each point. They cannot establish that a host will poll again.
