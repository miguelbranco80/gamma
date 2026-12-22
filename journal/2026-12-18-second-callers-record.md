# The second caller was waiting

18 December 2026

A check for the right ledger record changes meaning halfway through a batch. It means the first caller's record at the start. Once that caller has received a receipt, looking up the very same record can be a mistake.

I took the checks out of the [payments Writer](../04-bench/exp4-payments/writer.gamma) and made the second lookup reuse the first item. Both records had the right type. The [release comparison](../04-bench/automatic/upgrade-guards/README.md#whose-record-comes-next) ran the caller twice, waited for SQLite to make the assignment and observed the wrong lookup after the first reply. The ordinary two-file review named the old `queued_item` rule. With recovery enabled the overall result remained open because the batch never produced the required two distinct results. We could still report the failed lookup.

In [both Workers](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/prior-queue.test.mjs) all six previous request predicates held on the original logic even with every caller and Worker contract removed. The calculation covers 17 send occurrences and checks every queue advance. A broken update during a retry left all the examples green and even made the final solver query look good. The earlier step checking that the saved queue stays true failed. Counting the final answer alone would have hidden that failure.
