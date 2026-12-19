# A correct queue can return a false receipt

19 December 2026

I changed Writer to return the right operation and posting with a made-up entry. In a test with storage checking its own ledger the publication rolled back. With a permissive callback, the waiting caller completed as paid. Lean accepted both histories.

That result was useful. Both histories obey the queue protocol. The caller received exactly the value accepted for that ticket, or nothing changed. To decide that the made-up entry is wrong we need an independent record of what storage accepted. The [transaction test](../04-bench/automatic/core-transactions.test.mjs) keeps that record in another database. The CLI labels its synthetic service and permissive callback.

For the other direction I tried to make an honest answer go astray. A third caller joined while the first batch was active. The service closed and reopened between the first two answers. The third caller completed in another batch. The [proof generator](../compiler/bin/core/queue.mjs) reads the stored answer, worker proposal, evidence arguments, changed caller version and nested event separately. Lean rejected eight edits to those observations, including a caller lost across reopening.

The queue theorem covers arbitrarily many batches under its premises. An application check supplies a finite history. The [CLI](../compiler/README.md#transaction-laws) requires at least one actual publication in its paired search when Lean is requested. It keeps rejected attempts too. An execution that only vetoes replies gives no evidence of a successful transfer.
