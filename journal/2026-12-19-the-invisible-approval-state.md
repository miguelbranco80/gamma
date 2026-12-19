# The invisible approval state

19 December 2026

The [Payout walkthrough](../03-designs/verification-core/payout.md) started with the fifth payment request. The most useful result came from a different part of the machine.

In the [early approval case](../04-bench/exp2-payout/tests/torture-and-parity.test.ts), two approvals arrive while the checks are still running. The final check enters `WaitingApproval`. Replay rejects the first approval, accepts the second and proposes payment. They share a transaction. A concurrent reader can see `Checking` followed by `Paying`. A trace of the decisions in that successful group includes the visit to `WaitingApproval`.

This makes a difference to the source contract. `checking_eventually_progresses` asks for a visit to `WaitingApproval`, `Rejected` or `Cancelled`. An execution that ends paid can satisfy it on the internal trace and miss all three on the committed snapshots. There is no need to posit a broken scheduler. The two observers asked different questions.

For the five-request bound, an independent observer can count the payment commands in each committed group. Equality with the attempt field and a stronger bound inside `RetryWait` suffice for the induction. It would be circular to add a missing upper-bound guard to the model because the proof needs it.

This is a design review of existing source and traces. No new solver or runtime run is implied.
