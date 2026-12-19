# The sixth command after migration

19 December 2026

I made a test v3 of [Payout](../04-bench/exp2-payout/payout.gamma) with unchanged handlers. The migration resets `attempts` to one only if the payment is waiting to retry after four issues. The shorter continuation and recovery samples agreed. The general migration check left this computed arm open.

Checking the old schedule as well as the new one gave the [restart comparison](../compiler/bin/core/restart-standalone.mjs) a longer script. The unchanged control matched 89 continuations and 292 worker starts from 207 SQLite images. Of those 381 comparisons, 34 began with a nonempty inbox. A fresh run reproduced all 180 evidence files over four TLC passes.

The edited migration changed one continuation. After input 17 both versions had the same timer. The fifth payout went out. Its timeout led to a lookup. When that lookup timed out the earlier code entered `NeedsReconciliation` and stopped. The candidate returned to `RetryWait`.

The checker can follow a changed wake for one more round. At 80 seconds the [test](../04-bench/automatic/core-upgrade-standalone.test.mjs) saw a sixth payout in SQLite and a matching adapter call with the original key. Whether the bank pays again remains a separate question. A proof for a fresh instance says nothing about the old commands already on disk unless the migration preserves the proof's entry conditions.

The [audio example](../04-bench/automatic/core-upgrade-schedule.test.mjs) checks the same machinery on queued edits, including what happens when we change the alarm and when we edit only the earlier TLC log.
