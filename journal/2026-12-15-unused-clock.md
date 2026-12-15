# When the clock has nothing to measure

The introductory payout included a clock it never read. The compiler included a before/after bit, a time step and a weak fairness condition even when no decision or expiry depended on them. In that case the time step left the rest of the state unchanged. It could never enable a delivery or remove one.

I removed those three pieces together and [compared the archives](../04-bench/compare-clocks.mjs). I checked every old state separately. Combining the successors of both copies first could have hidden a missing option in one of them. Each erased time step flipped only that bit. Each remaining step kept it. Initial snapshots, remaining fairness clauses, claims and witness results agreed. Changing a label on either side, redirecting an old clock edge and dropping the initial mark each broke the comparison.

Across 33 bounded checks, including repeated examples and mutations, 768 states became 384 and 1,990 labelled edges became 885. Of the old edges, 220 advanced only the clock. Build time also includes compilation, startup and the other checks. The ordinary and owner payout models with a six-day cutoff still need a clock. [An independent expiry](../04-bench/deadlines.test.mjs) can still arrive even in a model without one.
