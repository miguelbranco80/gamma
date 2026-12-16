# Release with zero calls to the service

16 December 2026

I changed the [drain example](../04-bench/exp2-payout/tests/fixtures/drain.gamma) to give `cancel` a dispatch cutoff of `now` and put `closes Check` on `Expired`. The handler for expiration closed the job. All the other answers retried. The compiler at `5a59ac6` accepted the program.

I ran the generated client against SQLite with a counting adapter. After `Failed("no")` the checkpoint held the job in `Draining`. The next pump reported one expiration, zero dispatched commands and zero adapter calls. The saved checkpoint now said `Rejected("no")`. The job was gone. No lying recipient or race between two machines was necessary.

The [runner](../runtime/src/runner.ts) originates those answers. The same problem applies to a timeout and to recovery of an uncertain write. There is no evidence from the service on any of these paths. The [checker](../compiler/src/ownership_tests.rs) now rejects all three declarations with `E0207`. Keep the obligation through a query or a new cancellation until the service confirms release.

This is deliberately stricter. It also excludes using the same annotation to mean that the caller merely stopped waiting. A genuine reply still depends on the service telling the truth. Which particular handle that reply can discharge is a separate check.
