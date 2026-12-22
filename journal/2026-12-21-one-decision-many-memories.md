# One decision, several histories

A source question about the first request and a question about the last accepted amount need different memories. They have no reason to extract their own handler guards, copy immutable inputs or decide independently what happens to an outstanding request when a machine enters its current state again.

The [graph](../compiler/bin/core/graph.mjs) supplies the source steps. [Attempt accounting](../compiler/bin/core/world.mjs) keeps a sibling on a stay, retires the old generation on entry and then counts new sends. An observer states which retirements it can justify. If a reply can be deferred, treating it as a fresh retirement at handling time can undercount work. That restriction remains explicit.

The [live work check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/work-exclusion.mjs) used to edit a copy of a timer handler to include a supporting fact. It now supplies this fact separately and has to prove the deadline in the same certificate. The finite slot case generates obligations from the same exits. A rejected candidate may lead to another guess. A solver error cannot count as a rejected guess.

I also removed retries of [witness induction](../compiler/bin/model/witness-exclusions.mjs) with different sets of links. A control now interrupts exactly one certificate. The underlying finite trace survives, while the attempted source exclusion stays unavailable.
