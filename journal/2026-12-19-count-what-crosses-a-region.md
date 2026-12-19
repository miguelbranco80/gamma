# Count what crosses a region

19 December 2026

A retry sends one more command, even if a program resets its own attempt field. I wanted to find out how far the decision table could get without using the field as our measurement.

The [algorithm](../compiler/bin/core/counts.mjs) groups cells where it is possible to return to the starting cell. If a command occurs on a step inside a reachable group we can exhibit a loop in the table. Otherwise all charges for that command occur between groups. Find the highest count on the way in to each one. Any path to that group must stay below that number or equal it.

There are two separate tests of this reasoning. A finite search found the same answers on [all three-cell graphs](../04-bench/automatic/core-counts.test.mjs) with three choices for each edge. Lean takes just the charged edges and the proposed numbers. No part of its argument needs to trust the grouping algorithm.

My first generator translated the numbers into a long pattern match on the cell index. On a chain of 100 commands the check took over nine seconds locally. A longer example reached the one-minute timeout. A balanced lookup over adjacent equal values brought the 100-edge case under a second. A single application of the theorem to a chain of 2,048 commands took about fifteen seconds here.

A loop is a useful warning about the limits of a projection. A missing distinction can let the graph repeat a decision that the program has to stop taking.
