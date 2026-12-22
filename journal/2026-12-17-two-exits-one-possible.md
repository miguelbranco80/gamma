# How can a complete rule have fewer exits than its source?

17 December 2026

Two existing integration tests failed in the clean run at `e8377ec`. Both failed because of the new handler inventory. Neither test expectation needed changing.

An abstract model can send an integer through a branch on `amount / 2 * 2 == 1`. An actual integer cannot take that branch. The exact decision analysis retained the one feasible exit. The inventory demanded two reported outcomes and changed the review from unverified to failed. Now each missing route needs a separate unsatisfiable query for its original guard under the decision assumptions. Changing the constant to 2 restores both live exits. Dropping an exclusion or changing its source line prevents a complete account.

The second case defers Add and Alarm and then enters Held. Held handles both, although Waiting set the timer. Count that alarm in Held and leave the decision open there. Assigning a fresh zero delay would misrepresent a queued event. In the [order experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/order-followup.test.mjs), Publish still distinguishes the two arrival histories.

The four relevant suites passed 38 tests with their original verdict assertions. The [handler audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-every-handler-get-an-answer) still reports 115 rules, 156 exits, 170 SQLite examples and 14 FIFO trials over the same 50 programs. Adding the two separate probes gives four more handlers, three still open. General deferred alarm checking remains work to do.
