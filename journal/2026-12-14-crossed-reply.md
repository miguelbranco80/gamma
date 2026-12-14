# Two requests and one crossed reply

14 December 2026

I started a payout and claimed both checks. I took the attempt number and generation of the budget check and attached the event name `Checks.run_compliance::Pass`. SQLite marked the budget attempt settled. The Gamma program discharged compliance. The two records of what was still owed disagreed in a single transaction.

I then removed the attempt identifiers entirely. The same event released compliance while both outbox rows remained dispatched. Sending `CheckTimedOut` as a caller event immediately took the payout into cancellation. These were low-level runtime deliveries. The ordinary generated client only offers methods for declared public events.

The [runtime](../runtime/src/sqlite-store.ts) now checks the channel using compiler-generated lists of public events, timer names and reply variants. Retiring a reply also requires the operation on the outbox row. Timer retirement requires the saved name and a reached deadline. The [negative controls](../04-bench/exp2-payout/tests/correlation.test.ts) retry the real inputs and check that the original work remains available. A worker with an older schema also refuses a new envelope.

A correctly routed response can still carry the wrong customer's receipt. A trusted adapter or a separate source of evidence must establish the meaning of that payload. Routing closes one hole on the way to a shared Writer.
