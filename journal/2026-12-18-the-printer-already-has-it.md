# The printer already has it

18 December 2026

A choir member can change the pickup name while a print order is in progress. The [first readers](../04-bench/exp15-counter/reading.md) checked the data carefully and missed the lost job. The earlier decision table said `enter Printing`. It assumed a reader would remember what entry does to a pending request.

I added an observation at that exact branch. The [event replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-work.mjs) records old attempts and alarm generations, even when somebody has queued an identical replacement. On a short direct path it tries the call again while the service holds the request. In the original, the print room's refusal settles the first attempt and the counter shows `declined` with the latest name. With one word changed, the same refusal produces no decision. Both observations now appear beside the corresponding choice. The comparison needs no print-specific rule.

The independent [print histories](../04-bench/exp15-counter/counter.test.mjs) also reopen the store and check the customer-facing result. [Additional controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-work.test.mjs) change a row only on the cancelled reply or disguise a cancelled timer as fired while its replacement is still active. Both invalidate the evidence. A changed example also withdraws the displayed claim.

The empty-queue proof is a separate result. Cancellation may be intended. It can also leave a machine displaying progress indefinitely while the remote service actually performs the job.
