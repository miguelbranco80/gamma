# Stock survives two bad edits

I appended a [checks block](../04-bench/exp18-prototype/warehouse.gamma) to the unchanged warehouse from the transfer trial. [The implementation](https://github.com/miguelbranco80/gamma/commit/22ca83a1) treats an invariant as a candidate that has to survive every entry and stay. It also asks whether each applicable transition actually meets the named promise. An `ensures` clause reads the request together with the saved values immediately before and after it.

The original proved all sixteen promises and the 156 listed calculations. The two harmless edits passed. All five seeded stock edits lost at least one proof. Reusing the earlier counterexamples was more instructive. A shipment that replenished the shelf still preserved the stock equation. So did a Cancelled reply with a hold that stayed live. The separate movement and ticket rules exposed both changes.

There is a cost. Each handler selects a desk and its neighbor again in the checks. This makes a second implementation mistake possible. The [independent histories](../04-bench/exp16-transfer/stock/cases.mjs) therefore remain part of the test. They also caught a host that always displayed Cancelled. The saved-state proof has no evidence about that display.
