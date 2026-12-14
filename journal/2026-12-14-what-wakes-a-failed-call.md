# What wakes a failed call?

No reply transaction runs when an adapter throws. We used to report the error and wait for another event. If that event never came the job could wait forever, even though a manual sweep would recover it.

The [managed client](../runtime/src/client.ts) now listens to the store. Only an outer commit publishes a work change. Each local reservation also publishes its end, including rejection. One slow sibling no longer holds up an independent timer, a new command from a fast reply or recovery of an earlier error. The pump still waits for the full group before returning. A separate bounded retry covers errors where the scan or claim itself fails.

Six [tests](../runtime/tests/driver.test.ts) failed on the previous revision. They now pass, together with a seventh that gives other work a turn during a long chain of immediate replies. In the [compiled Pi parent](../04-bench/exp7-pi/driver/README.md#current-results), deleting just the release notification delayed recovery past the 200 ms lease. The write still had exactly one record. The missing step was learning its outcome. I would keep both observations in CI.
