# Why did deleting a redundant rule lose the diagnosis?

17 December 2026

The [last experiment](2026-12-17-before-the-second-send.md) left an odd reliance on `enforce allowed on Recorder.mark(y) => y == y`. That rule always accepts. Removing it should have no bearing on whether 713 can be sent as a restricted integer. Yet the two request positions vanished from the failed review.

The grouped decision check had borrowed the operation list from the compatibility checker. That comparison looks only at operations with executable rules. The [compiler](../compiler/src/compat/guards.rs) can now enumerate every remote request on one version, including the argument and context constraints. An [independent inventory](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/request-audit.mjs) compares the list with both generated protocols and checks that the old guarded queries are unchanged.

Of 105 operations in 53 programs, 24 appear in the guard inventory. The three grouped caller and alarm decisions now have successful payload proofs, including `Revise` in the dispatch example. I ran the audit, the Rust suite and 71 selected tests. The bare [Printer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-multiple-payload.test.mjs) reports the same two positions and both queued failures. Skipping validation on the host invalidates the report even if the durable rows are correct.

This answers a narrow question about the arguments, on handlers that also have positive executions. There can still be errors in other expressions or a later decision. The author supplies no redundant guard.
