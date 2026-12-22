# What arrived after approval?

16 December 2026

I tried to describe the exchange check in one sentence. “Same quote and approval, same purchase afterward” sounded reasonable. It was too broad.

In [one test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/record-flow.test.mjs) we hold the quote open, queue a purchase for forty, then approve the order for ten. The approval queues ten. Both calls reach the adapter afterward. Change forty to fifty and the approval still looks identical. All three field equalities hold for the new order. The first purchase delivered after approval is a different one.

This distinction also affects how we test the checker. One [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/record-flow-audit.mjs) starts afresh and keeps a history of every relevant input. A later write can test several earlier implications. The audit deliberately gives two false promises about a program that replaces an order with another one. Both promises fail. Across the actual reports all 144 cross-run implications and 88 record equalities survived the finite exercise.

The [second audit](../04-bench/automatic/scalar-decision-audit.mjs) asks a narrower question about the translation. It compares a generated decision to the mathematical relation using typed arguments and saved values we choose ourselves. That gives us cases we might never reach through startup. Neither exercise says that an external recipient has the same understanding of an order.
