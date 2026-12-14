# A wait is a schema name

14 December 2026

The [small transfer](../04-bench/exp2-payout/tests/fixtures/transfer.gamma) takes three operations. An approval supplies a proof. The bank may post a payment and lose its answer. A separate lookup can recover the receipt. The task needs both that receipt and the original approval after a restart.

I chose to keep one piece of state machine syntax visible in sequential code. `as Paying` names the saved wait. Numbering awaits by their order in the file would make inserting a new one before payment dangerous during upgrades. The [translation](../compiler/src/task.rs) constructs the current state schema from the names and earlier typed results. The existing checker handles the resulting machine. Recovery enters its own named state and rejoins the original continuation when a result is available.

The [test](../04-bench/exp2-payout/tests/task.test.ts) observed approval, one bank call and two lookups across two restarts of the SQLite runner. A cancellation before approval prevents the write. A cancellation during lookup leaves responsibility with the task. A direct retry of the bank write fails compilation. The model checks that the payment wait eventually leads to lookup or completion under its fairness assumptions. A failing bank could still leave us looking forever.

The first version saves every earlier result. A smaller frame and compatibility checks for changed waits remain open.
