# One payment is enough to see a swap

16 December 2026

Our paired search fixes an approval and asks what else can vary. I tried the obvious bad payment. The approval request correctly supplied the payee and the operation. The later call to the bank [reversed the arguments](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/crossed-fields.test.mjs). The search found zero pairs. Fixing the earlier request fixes the later mistake too.

The two requests both carry a `Payment`, and the write uses the permit returned by that particular approval. [Comparing those records](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/crossed-fields.mjs) gives a much better answer. In a guarded execution the operation came from the payee and the payee came from the operation. The printed report points to both locations. A separate SQLite run inspects both claims.

In a scratch experiment with three string fields there were 27 ways to wire them up. All 54 changed positions were identified, including one-way reuse. The check was quiet on the 22 earlier programs with and without their contracts.

A train booking shows why I would leave this as a factual observation. A quote can lead to a booking for a return trip. The departure and arrival fields trade places by design.
