# Can the worker enforce the order of its clocks?

17 December 2026

The [ticket desk](../04-bench/automatic/handoff/README.md#can-the-worker-enforce-the-clock-assumption) allows at most three adapter calls under ordered clocks. Supply a reading of 11 ms at dispatch, even after deciding to retry at 12, and all eight attempts in the test can get through. A monotonic clock for decisions alone does too little.

Set [`enforceClockOrder`](../runtime/README.md#ordering-decisions-and-deadline-checks) at creation. A committed decision records its time in the same transaction. Work with a cutoff must be claimed no earlier than the latest decision. At the final check the reading must be at least the time of the claim and the latest decision. An earlier rule missed a request queued at 0, claimed at 12 and checked at 11.

The [SQLite tests](../04-bench/automatic/handoff/clock.test.mjs) got three handoffs across reboots. Disabling the last check restored eight. Changing the program to renew the deadline also permitted eight, even with the checks running.

The choice is deliberate. An old instance lacks a trusted initial sample. A stale clock can delay cancellation. A rejected handoff leaves a claim that can later produce `UncertainCrash` without ever starting the call. The check stays optional. Its setting persists for protected instances. Physical time at the provider remains outside the claim.
