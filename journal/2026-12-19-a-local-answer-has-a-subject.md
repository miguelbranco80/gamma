# What did the caller actually ask for?

19 December 2026

The local caller now [remembers the actual request](../compiler/bin/core/delivery.mjs) alongside the suspended frame. For the [payment task](../04-bench/exp4-payments/payout-v2.gamma), the original posting and the queued posting agree on entry to `Recording`. Given the incoming rule we can conclude that the received posting equals both.

Replace the queued posting with the authorization string. A matching answer can now disagree with the saved posting. Remove the incoming check instead and it can disagree with the ticket itself. Both changes kept the shape of the local protocol. [The tests](../04-bench/automatic/core-callers.test.mjs) check the implications and require a possible resumption as a positive control.

An experiment with the [publisher](../04-bench/exp5-publish/publish.gamma) exposed another distinction. The first reply could reach the correct ticket and fail `decision_matches`. When looking for a success I tried excluding each individual reported failure. That let the solver choose a caller context that failed the prerequisites of all the rules. None of the implications failed. SQLite still refused publication.

The [second search](../compiler/bin/core/pair-search.mjs) now asks to pass the prerequisites and relevant rules at every step. The original refused run leaves two tickets open. In the accepted run both callers advance one revision and retain their own answer after reopen. Synthetic replies and a permissive callback still leave the truth of the underlying Git decision open.
