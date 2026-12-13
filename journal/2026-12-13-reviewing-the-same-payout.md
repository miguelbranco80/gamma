# 2026-12-13 — Which line would have stopped the sixth call?

We compared [three ways of writing the same payout](../03-designs/payout-languages/side-by-side.md). A puts conditions on ordinary functions. B makes the author list disjoint cases. C lets values carry evidence about the order they belong to. These choices cut across the earlier debate about statecharts versus direct flow.

B exposed a useful question. If a lookup misses after the fifth attempt and the next possible wake is already too late, did we exhaust the budget or run out of time? Both facts hold. A branch order quietly chose expiry. B required us to decide. In C the decision moved to the definition of the possible results. I prefer seeing those alternatives together when reviewing the business rule.

C exposed another question. A receipt number can be genuine and still have come from the wrong posting. The first decoder sketch separated a verified number from its origin. Keeping the authenticated posting intact helps every design. A dependent type may earn its cost when the relationship has to survive several transformations.

The most sobering edit was changing five to fifty everywhere. Each design could be made internally consistent. An independently maintained limit and a history that actually reaches it still matter. The next comparison should count whether readers spot the change and how far they have to chase the reason.
