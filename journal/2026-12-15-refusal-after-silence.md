# A refusal after silence

The [December 13 experiment](../04-bench/payout-translation.md#the-retry-that-broke-translation) needed a policy where the first and second attempt had different meanings. The stored attempt number preserved the distinction. Today I could ask TLC about it in terms of the published answer.

I ran the previous behavior against a ledger in [three cases](../04-bench/delivery-audit/disputes.test.mjs). The worker had timed out, crashed with an abandoned claim or received a true negative lookup before a delayed posting. On a later credential error it answered `Rejected` in each case despite a recorded payment. A permanent error was final for the particular call. It said nothing about the previous one.

I changed the [machine and its TypeScript counterpart](../04-bench/exp2-payout/README.md#when-can-we-report-a-rejection). A retry refusal preserves the key for reconciliation. A first refusal can still end the order under the stated evidence assumption. CI now requires both paths. Lean checks the two emitted comparisons. The policy also caught changing just the published status.

This gives one other counterexample a shorter path. Resetting the retry count to one loses the distinction before the sixth request. Resetting it to two exercises the separate payment limit. Both controls remain.
