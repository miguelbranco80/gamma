# Every unit accounted for, wrong order cancelled

The [frozen trial](../04-bench/exp16-transfer/README.md) found an overflow in the refund edit. With smaller numbers, it could also create stock without overflowing. We now have a proof of the missing condition on the original two-desk program. It checks the initial state, one arbitrary event and by induction any finite history.

I expected the fulfilled-total edit to be a good test. Replacing the running count by the last shipment makes the arithmetic easier. It failed the new conservation check, as did the wrong refund. The stale cancellation still verified. The unit moved from a held ticket to the available count. Every unit was present.

[Three additional conditions](../04-bench/exp17-computation/tickets.dfy) covered the ticket mistakes. Then I changed the answer for a busy desk to a shortage. Both proofs passed. The existing SQLite scenario failed.

The claims were chosen after seeing the mistakes. They tell us which observations distinguish these versions. The [new trial](../04-bench/exp17-computation/README.md#back-to-the-two-desks) also makes it possible to ask a narrower design question. How much of the induction can the compiler provide once the owner writes the equation? The definition of a held unit belongs to the application. The walk over a finite event history looks the same in every case.
