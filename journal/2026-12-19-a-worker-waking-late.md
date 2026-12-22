# A worker waking late

19 December 2026

Send a request with a three-second timeout. Set a timer for a month from now. Surely the request has finished before that alarm? Only if a worker actually started it. After a late wakeup the [runner](../runtime/src/runner.ts) fires due timers before claiming new requests.

Four small examples previously passed their bounded progress check with unresolved arithmetic. The [new search](../compiler/bin/model/competing-deadlines.mjs) reproduced a failure in each. One worker missed its chance to escape. A second received a prompt answer that left a zero behind. Another needed a timeout. The fourth needed two requests dispatched together, with the second timing out six seconds from the original handoff. Resetting its clock after the first response would have produced the wrong history.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/forced-timer.test.mjs) also run the same order with an early and a late pump. One completes and the other fails before a single adapter call. Every reported failure still needs a successful prefix and the same error from the compiled decision and SQLite. The archive records durable timer IDs and actual handoff times.

A competing schedule can now give `E0830`. [A separate launch](../04-bench/automatic/verify-evaluations.test.mjs) outside the input sample still needs the exit proof. The schedules are bounded examples, with simulated clocks and adapter responses.
