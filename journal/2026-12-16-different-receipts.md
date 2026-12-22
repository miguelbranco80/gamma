# Two receipts for one payment

16 December 2026

We kept the wrong edit and regenerated the whole program. The formal model, saved state, and executable view agreed. Then we read the same finished payment as two clients.

In [the payment task](../04-bench/exp4-payments/payout.gamma) the old client got the entry identifier. The newer one got the posting identifier. Each of the 127 paid outcomes in 133 terminal observations showed the discrepancy. These were SQLite recovery schedules with simulated services. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/ticket-answers.test.mjs) reads the actual values from the final result. It checks the archived location of the sample too.

We ask whether that difference is deliberate. Earlier in the same payment one view already says `Posted` while the other still says `Pending`. They have different audiences. A rule requiring both clients to see identical answers at every step would reject the working example.

Changing both versions to return the ledger identifier removed the question. Comparing the new program with its previous release still pointed to `views.v1.receipt.value` and replayed the difference. A previous implementation can supply evidence that no comparison within this build could provide. Whether the bank identifier belongs on the ticket remains a decision for its owner.
