# How many turns of that loop ran?

19 December 2026

TLC showed the worker [watching forever](2026-12-19-what-does-watching-promise.md). Could the real queue remain stuck for the first few turns?

The [replay](../compiler/bin/core/cycles.mjs) takes the actual path in the TLC log, including the transition back to the loop. For each selected decision the query needs its source and destination observations and its joint effects. One set of values must flow through the entire prefix. Repeating the same state name three times would be much easier.

For [Writer](../04-bench/exp4-payments/writer.gamma), SQLite admitted one caller, assigned the ticket and dispatched a write. The synthetic adapter returned `UncertainCrash`. This is a legal adapter reply even without a reboot. After three five-second watch timeouts there was still one unanswered ticket. [Indexer](../04-bench/exp5-publish/indexer.gamma) waited for its first successful read instead. The same machinery replayed Payout's cancellation loop with four uncertain adapter replies, all at the same legal time. A watch timeout and an immediate uncertain answer exercise different assumptions about elapsed time.

We re-read the committed requests, timers, ticket count and response predicates at each decision. We checked reopen. We did not establish every scheduler action or the behavior of a live recipient.

A [tiny counter](../04-bench/automatic/core-temporal.test.mjs) exposed a different problem. Each iteration can return to the loop once, viewed in isolation. The model discarded the counter, so TLC showed a cycle. The program starts at zero and exits after two increments. Three repetitions failed to replay. This gives us a small test for recovering lost information automatically.
