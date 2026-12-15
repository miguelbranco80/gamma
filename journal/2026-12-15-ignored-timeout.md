# The ignored timeout still settles a request

While checking input coverage I found a case where the word `ignore` suggested the wrong model. A machine starts one request. Success ends the machine, a caller can cancel, and an ignored timeout leaves it open. In the [store](../runtime/src/sqlite-store.ts) the attempt is retired before running the handler. I observed an accepted timeout, an open machine and a settled row.

The old [exporter](../compiler/src/codegen_tla.rs) had no timeout step. With only success left in the fair group of remote answers, TLC accepted both “while open the request is pending” and “eventually finish” in six states. Keeping a named success action and checking for deadlock would miss both errors.

An ignored remote answer now uses the same attempt, cutoff and outbox rules as an ordinary reply that stays put. It preserves handled-event history. The [test](../04-bench/verify-cli.test.mjs) gets separate safety and progress failures, accepts the version that ends on timeout and requires a reachable state with a second request still pending. It also sends a duplicate to SQLite. This result concerns the lifecycle of an outstanding request. It says nothing about whether the recipient acted.
