# A debit after the ticket says Paid

I delayed one bank request in [release one](../04-bench/exp4-payments/payout.gamma). The service saw fifty negative lookups. I closed it, upgraded the live database to [release two](../04-bench/exp4-payments/payout-v2.gamma), resumed the ticket and let it ask fifty more times. I compared all one hundred queries and both client views at every step in [four executions](../04-bench/exp4-payments/release.test.ts). The prefixes were identical. Cancellation was refused and Gamma had issued one post.

In the first execution I never delivered the request. The ticket was still pending at the end of the test. In the second, releasing it after the last lookup got us to `Paid`. In the third I delivered exactly the same command again after payment. The mock bank had its original record, so the duplicate produced no new debit.

The last execution differed only in the bank forgetting that record before redelivery. I used an independent SQLite trigger retaining each debit even when the lookup record disappears. It counted two. The ticket still showed the same posting and one ledger entry. The sender, the authorization, the command, the idempotency key and the final answer had all stayed the same.

This is a simulated retention failure. For the safety claim we need a reason that a duplicate can no longer arrive or a decision that remains available when it does. A hundred negative results establish neither.
