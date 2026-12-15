# The same local run and two different ledgers

I kept the two calls to the bank from [one run of the compiled payout](../04-bench/delivery-audit/delays.test.mjs). Both carry the same key, approval, amount and absolute cutoff. Each arrived at the adapter on time. Both replies and the reads timed out. The local audit passed across three SQLite connections. The last state asks for reconciliation.

One simulated bank posted the first request immediately. On day seven minus one millisecond it could still recognize the retry. A millisecond later its seven-day retention promise allowed a second posting. Both simulations satisfy the example's retention assumption. A second bank checking the original deadline at commit refused both late arrivals. It could also refuse every copy if all of them were late.

The [SCMP and RIFL protocols](../02-studies/verification-coverage.md#after-records-have-been-collected) have different mechanisms for refusing stale work after collecting records. Either takes more than observing an empty cache. That distinction makes it possible to state a precise question about the adapter agreement. How much total delay can one allow between the last moment the client controls and the recipient's atomic decision?
