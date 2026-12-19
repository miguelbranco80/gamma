# One proof for many requests

19 December 2026

The first full Payout run produced 123 outbox rows across 22 histories. A proof per occurrence would repeat the same work many times. These executions contained only seven different sequences after projecting each request to its mode, reservation generations, adapter entries, settlement and reopened state. In Writer and both callers the corresponding figures were 30 requests in 11 histories and four projections. Counts include independent attempts at different questions and both orders of a race. They are not counts in one execution of the business process.

The [exporter](../compiler/bin/core/generations.mjs) shares proofs only after checking each history again against the original inventory. Each per-request reference stays in the report. An empty run cannot supply evidence for a missing row. The [two statements](../compiler/README.md#checking-each-request) check the sequence, including the generation presented by the handler input, and recover the older worker counts using the number of calls seen directly at the adapter.

The [tests](../04-bench/automatic/core-protocol.test.mjs) change the input to Lean directly, after the ordinary executable checks. Supplying the first reply instead of the second, changing the generation on reopen, omitting a reset or reducing the adapter count must break the proof. Separate controls remove an entire sample or change the reference before export.

A successful application run exercises the correspondence of the observed requests only. In particular, an operation declared as a read can still have a dishonest adapter. The proof can allow recovery of a read while the real adapter makes that choice unsafe.
