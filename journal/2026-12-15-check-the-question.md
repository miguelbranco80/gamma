# Checking the question TLC answered

[The earlier checks](../compiler/src/verify/coverage/effects.rs) protected several decisions in the generated graph. They would accept a compiler that translated “the machine issued two requests” as “the machine issued one.” A machine that sends just once helped isolate this possibility.

I [changed the exported formula](../compiler/src/verify/coverage/tests.rs) for that case. The model and configuration were otherwise intact. Ordinary TLC passed. A [second evaluator](../compiler/src/verify/coverage/claims.rs) found the original Gamma invariant false on the graph TLC just explored. The same exercise caught remembering a different event and omitting the update that records which event happened since the last reset.

A separate check follows each reachability run through the main graph. It compares the state, pending requests, ordered queue, history, resource bits, saved fields and counters at each step. Asking the witness search to stop at the wrong destination returns a real path through that graph. The source condition fails at the end. An export that pretends no path exists also disagrees with the source calculation.

For [Payout](../04-bench/exp2-payout/payout.policy) the check covers nine invariants at each of 702 states and 27 snapshots across three witnesses. Both evaluators can agree on the wrong answer if the behavior is missing from the graph. This is a reason to keep the concrete SQLite controls.
