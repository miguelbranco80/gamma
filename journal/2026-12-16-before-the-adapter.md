# The program stopped before we sent the write

16 December 2026

The recovery experiment asked why a reboot could not recover a request that an adapter had seen. Both lanes had been claimed together. The first read had already reached its cutoff. Handling `Expired` synchronously moved the program to a terminal state. The other claim was now cancelled in SQLite. The runner still had it in memory and called its adapter.

We changed that second read into a write. The old runner called it in `Stopped`. The [new runner](../runtime/src/runner.ts) checks each member after sampling the clock and before it calls the adapter or delivers an expiry. The check includes instance, attempt, generation, boot, route and dispatch status. An elapsed lease by itself does not disown a live local call. A clock callback can also dispatch synchronously. The [tests](../runtime/tests/siblings.test.ts) include that case.

We [reversed the order](../04-bench/automatic/recovery.test.mjs). Starting the write first leaves the same cancelled row and the same terminal result. The recipient has a write in that case. Starting the expired read first now leaves it with none. Both orders reproduce after a crash following creation.

Cancellation cannot recall a handed-off call. A prerequisite has to hold before issuing a write. Issuing a check alongside it still allows the write to start first.
