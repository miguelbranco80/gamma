# Who believes a receipt?

19 December 2026

I replaced only `entry` on the way from a confirmed read to a local answer. The [copy question](../compiler/bin/core/copy.mjs) lost its proof. The original caller's `own_receipt` continued to hold.

I ran the generated programs with the [payments recipient](../04-bench/exp4-payments/providers.ts) and a different SQLite file for the service. With the real verifier, the proposal reached the evidence check and rolled back. Replacing the callback with one that always returned true let Ann see `Paid` with the invented ledger entry. The independently stored receipt still had the original reference. Copying a lie faithfully would be another way to get here.

The [transaction controls](../04-bench/automatic/core-transactions.test.mjs) also captured a failure after the evidence check. A division by zero in the resumed task undid the answer and the worker's advance. The earlier claim remained dispatched. A second connection could see neither staged change during a successful resume.

Reopening and reclaiming have different effects. A direct delivery on the original generation still worked after reopen, before recovery. Delivered during a replacement read, that generation was a duplicate. Two tickets shared the attempt number 3 and were correctly resumed by caller address.

Finally I closed the store after claiming the batch write and before reaching storage. Recovery delivered `UncertainCrash`. Nine real reads returned without evidence. The worker had reached `Watching` and both callers were still waiting. This is a finite observation. A conclusion about eventual delivery needs a progress property for the remaining tickets and an assumption explaining how the missing write could ever appear.
