# Can the caller tell that this answer is final?

17 December 2026

A number on a screen can stay the same when work finishes. A customer seeing that number has no way to know whether another change is possible. The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-caller-recognize-the-last-answer) first asks whether the complete view survives after completion. Then it asks whether a public field separates all terminal and live states.

The depot exposed a missing case immediately. Its recount state can show either of two instructions. Collecting both alternatives established separation. Changing just one to `"Filed"` breaks it, as does allowing the badge holder to supply arbitrary text there. The terminal read is still stable. In a separate three-view control one answer can overflow, one remains ambiguous and one identifies completion.

I tried the public command on the robot desk, gallery, race, repairs, payout and parts depot. Together they reached twenty terminal states. Two reopens per state produced 387 comparisons. A new event ID can be accepted and recorded even though the saved revision and every checked answer stay fixed. A store edit that bumps that revision contradicts the check.

The [three Lean results](../04-bench/automatic/FinalReads.lean) use no axioms and concern the worker model. The bridge to real code still assumes the managed store rules. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/final-reads.test.mjs) include stale replies, keyed service admission, changes to the host and migration. No result here promises that the worker finishes or that another service honored the answer.
