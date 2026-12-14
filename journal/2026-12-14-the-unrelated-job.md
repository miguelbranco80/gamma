# The unrelated job

The [Pi study](../04-bench/exp7-pi/driver/README.md#why-the-prototype-stays-here) showed early recovery after adding more scans. I tried the original client again. A second instance starting on the same store caused the very same scan. A five-second write with a 200 ms lease, or a 60-second write with the default 30-second lease, changed from Done to NeedsReview when the second job started at expiry. The first job still wrote once.

Four [tests](../runtime/tests/live.test.ts) failed before the change. An unrelated job could also send a live read again. And an adapter can inspect or drive the runner before its sibling even starts. The [reservation](../runtime/src/execution.ts) therefore covers the whole claimed group before the first call. Each attempt releases its own reservation. A failed read can become recoverable while a write from the same group is still outstanding.

This changed the original prototype result. Looking at the lease immediately after a claim used to schedule recovery, sometimes too early. With live calls protected there may be no wake to schedule at that point. Rejection itself must wake the scheduler. A fresh store still recovers an old boot. A live second owner would violate the single-owner assumption, and local reservations say nothing about a provider after a timeout.
