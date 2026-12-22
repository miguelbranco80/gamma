# What if the balances keep moving?

16 December 2026

The customer has one cent and owes two. Moving that cent between cash and credit changes both fields. A check that tries to freeze either field loses the reason this customer will never pay.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-if-the-amounts-keep-moving) observes one real transfer, proposes a relationship among the balances and the amount owed, then asks the solver to break it using any caller. The original example and the proof have different jobs. SQLite shows the situation can arise. The proof rules out a way forward even after arbitrarily many calls.

One [payout variant](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-relations.test.mjs) let an operator revise the tax after the lookup found nothing. The handler moved money from goods to tax without fixing the total. A one-line repair allowed the next lookup.

We built the [finite comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-relations-matrix.mjs) from 16,464 actual transitions. All six broken conservation arguments were refused even though the shortest paths out took seven to nine calls. The same edited programs had another hundred stuck starts. A single example can justify a general proof about its class and still say nothing about those other starts.
