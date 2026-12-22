# Which of two correct bookings wins?

17 December 2026

The [historical comparison](2026-12-17-can-a-shorter-view-hide-a-rule.md) found one policy edit with an identical decision view. A print shop could promise either the cheapest quote or the earliest pickup. Both programs used a real quote, stored that quote and sent the same fields. That is useful evidence about the record. It leaves out the customer's question about price.

The [decision view](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-offer-gets-chosen) now puts the separate selection theorem in the state that makes the choice, next to its event. It says what happens if either record would have won on its own with all other inputs fixed. For the print shop this includes a price tie, a time tie and which press wins if both fields tie.

I first attached the rule only to a complete handler. The [radio test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/choice-review.test.mjs) failed. It had every example needed for the ranking but only three of five examples for the surrounding decision. The reader now keeps the independent ranking result and still flags the incomplete rule.

The tests swap the priority fields and change the tie, remove one solo run, repeat a triple, change the state and remove a solver answer. They check the saved data again even after recalculating the evidence digest. Reopening a saved report still trusts the original compiler and solver. A digest detects an accidental edit and cannot authenticate who produced the report.
