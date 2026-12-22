# What goes to the bank?

16 December 2026

We established that a warehouse decision demands two matching counts. It could have checked those counts and sent a third number. That distinction also matters in payout. An approval can be present on every path to the bank without describing the order we actually send.

We now [infer equations](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-did-we-actually-send) about the arguments of each request. On payout v2 the operation and payee reach the bank from the corresponding starting fields. The fee and net add up to gross. Division by 100 gives the fee. All four operations agree on those facts. We did this with the contracts removed.

Three changes tell different stories. Switching the operation and payee loses their equalities. Adding one to net breaks conservation. Changing the divisor to 200 preserves conservation. Gamma found the new fee rule too. It cannot decide which schedule the bank promised. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/outgoing.test.mjs) run the real task and Writer with gross 347 and separately alter a stored request before delivery.

The 22-program run yielded 208 equations and 145,912 comparisons with the generated decisions. We have a way to catch a surprisingly large class of mistakes using the prior program as evidence. If both versions sent the same wrong order, we still need an outside source of intent.
