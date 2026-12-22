# Which payment finished?

16 December 2026

The Writer keeps an order in a batch. One field is an ordinary record. Its sibling is wrapped in an option. We could follow the payment operation through the optional tail yet sometimes lost the same field in the head. The artificial depth cutoff depended on which code path visited the record.

Use the same depth for both. In the bare [payment Writer](../04-bench/exp4-payments/writer.gamma), completing the last item on confirmation now implies that the answer matches the head's operation and posting. Replace the operation with the payee. The inferred relationship changes, while the other conditions survive. The [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluation-records.test.mjs) runs the two compiled decisions against three operation values and two postings each. Nothing in the type of these strings alone would tell a reviewer which was intended.

We also follow a known named constructor into the value it actually validates. Changing a positive guard to allow zero exposes a failed refinement. Eagerly evaluated arguments matter even when their result is discarded.

Of 130 combinations of handler and operation, four still have missing scalar terms, down from 29. The independent check compared 156,784 outgoing values or equations and 14,529 handler conditions over 89,093 decisions. These are checks against sampled executions, with the general implications supplied separately by the solver.
