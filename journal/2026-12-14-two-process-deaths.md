# Two process deaths and a field rename

14 December 2026

The earlier experiment needed a handwritten set of Rust rules. Today the compiler accepts a [sequential payout](../04-bench/exp4-payments/payout.gamma), an [explicit Writer](../04-bench/exp4-payments/writer.gamma), a shared call and two client views. The host binding and `gamma run` open the same service.

We [interrupted both executions](../04-bench/exp4-payments/parity.test.ts) with two bank postings already durable and one acknowledgment still absent. After recovery, we stopped again when the first client had its receipt. For the standalone worker those were real process kills. For the calling application they were explicit service closes.

The next release renamed a private field. An old client retry still saw Pending. The newer client saw Posted and the original bank receipt. We replayed the other customer's answer and then changed only the ledger reference. Neither could complete the second caller. Recovery used the saved readonly watch. Both customer orders produced identical observations in the two runs, including attempts at the fake recipients.

That result supports using one implementation in both deployments. It leaves a shared failure mode. A mistake in a generated decision or SQLite serialization can affect both identically. The independent expectations about each recipient, the prior public answer and the exact call counts therefore carry more weight than agreement between the two entry points. A model of either participant alone cannot tell us who owns the remaining ledger request.
