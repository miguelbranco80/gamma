# How long does one solver call get?

17 December 2026

One of 192 groups failed locally. [The pending request matrix](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/order-request-matrix.mjs) expected 0 and 2. The row had neither endpoint. It passed immediately on rerun. The assertion had discarded the reason for leaving the row open, so we cannot recover the exact cause of that first failure.

I held the first optimization process for 600 ms and got the identical assertion, including the expected endpoints. The search allowed three seconds in total but only half a second per invocation, including process startup. Give an individual solver process up to 1,500 ms, capped by the time left. Leave the total time, call count, exclusion queries and both SQLite witnesses unchanged.

With that same delay all 24 programs and 192 histories passed. With a two-second delay the test failed as intended. It identified the first solver call, the 1,500 ms timeout and the particular machine edit. The separate [eleven range and order tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/order-requests.test.mjs) passed. A busy machine can still exhaust the budget. In that case the reviewer has no bound to offer.
