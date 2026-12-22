# One quote, two prices

16 December 2026

We gave the service a total price and sent the shop twice the price before tax. Varying either part separately changes the total. The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-search.mjs) found two starts that keep the sum fixed and change the amount sent to the shop. Both purchases reached the adapter on SQLite. With twice the total instead, the [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-proof.mjs) establishes agreement across any two successful purchases under that quote and answer.

In the original parallel payout the same `Approve` can accompany different amounts. The budget and compliance checks see the differing amounts earlier. For a reviewer this is the difference between asking what the approver actually saw and declaring the payment unauthorized.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/exchanges.test.mjs) include an uncomfortable case. All seven fields sent to the bank are fixed by the request to the approval service and its answer. Reverse the payment ID and payee. The result is still fixed. We need to ask both whether the earlier information determines the later values and whether the later values preserve the earlier ones.

The [independent audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/exchange-audit.mjs) confirmed the reported equalities and variations on a finite domain. In the bare programs we kept 18 inconclusive fields separate from ten combinations where we could not reproduce a write.
