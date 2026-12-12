# 2026-12-12 — What the payout counterexample actually proved

Two early approvals produced a legal SQLite trace that the generated model rejected. A set of event names collapsed them. The model now keeps a bounded FIFO of two tags. SQLite still takes the full queue. The [trace test](../04-bench/exp2-payout/tests/verify-tla.test.ts) checks the replay phase and rejects a missing replay. The separate runner test checks who actually approved the payment.

The deadline mutant was subtler. Dropping the deadline guard in reconciliation used to remove fairness for the lookup timeout. TLC could then leave the machine waiting forever. That failure said more about the exporter than the payout logic. The timer in the retry state still checks the deadline.

We now attach fairness to event delivery across all branches of a handler. We kept the original liveness properties and independently added a benchmark rule against scheduling or issuing retries after expiry. Removing the first guard or reversing either comparison violates that rule. Repeating the lookup forever violates the original settling property. Extracting a boolean alias and negating a reversed comparison leave the model unchanged.

These checks depend on one modeled cutoff and two internal state transitions. The experiment still needs an independent observable contract that survives state renames.
