# Two commits in one pump

19 December 2026

I changed the final retry check in [Payout](../04-bench/exp2-payout/payout.gamma) from `>=` to `>`. The symbolic search could reach equality with the cutoff. The generated decision issued a command there. The [first replay](../compiler/bin/core/replay.mjs) still failed to confirm the execution.

There were two problems. A value suggested for the clock of a simulated reply could exceed the lifetime of the actual request. Replay now tries an early answer as well. The next difficulty was more interesting. One call to the [pump](../runtime/src/runner.ts) had two commits. First it fired the waiting timer and published the payment instruction. Then it observed that the new instruction had already expired. It delivered `Expired`, leaving the instance in `NeedsReconciliation`. Comparing only the last checkpoint with `Paying` had lost the earlier publication.

The observer now reads the actual store at its existing post-commit callback. It checks the requested checkpoint and records the subsequent transaction separately. A deferred replay within one transaction has no independent publication. The [controls](../04-bench/automatic/core-payout.test.mjs) also separate two other histories. A changed key is visible in the rejected proposal. A shifted deadline reaches the database. A single error status for all three would tell a reviewer too little.
