# Print desk dispatch

An editor needs a single print run by a fixed pickup deadline. The order ID and pickup deadline stay fixed throughout the job. Prices and budgets use whole cents across the full range of Gamma’s `Nat` type. The public status starts as `Open`.

## Collect quotes

Ask Pier and Hill concurrently for the current artwork and copy count. Each request has a 12-second timeout. Collect offers for ten seconds. Only offers received strictly before the round closes count, even if the timer runs late. A busy shop or a timeout leaves the other shop in contention.

Until the selection timer runs, the editor can raise or lower the budget without disturbing quotes or the clock. Revising the run starts a fresh ten-second round with both shops and the current budget. Discard old offers and late answers to old requests. Withdrawing ends the job as `Withdrawn`.

## Select and book

When the timer runs, consider only offers matching the responding shop and the entire current run, with a nonempty ticket. The price must be at most the current budget and pickup no later than the deadline. Both pickup and offer expiry must still be in the future. Choose the lowest price, then the earliest pickup, then Pier. One eligible offer is enough. With none, report `Unavailable`.

Submit a single booking with the original order ID and the chosen quote. Show `Booking <shop>` and ignore further edits and withdrawals. Skip submission at or after the earlier of pickup and expiry. A skipped submission or explicit refusal means `Unavailable`.

A receipt must match the order ID, shop and ticket to show `Reserved <shop> / <ticket>`. A mismatch, three-second timeout or uncertain delivery after a crash means `Check <shop> / <ticket>` using the selected quote. Leave reconciliation to the editor and never rebook automatically.
