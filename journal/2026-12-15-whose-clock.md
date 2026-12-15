# Whose deadline expired?

At 1,000 ms an operation was queued with a deadline of 2,000 ms. The
machine saved 11,000 ms. On later retries it would use the saved field.
The previous exporter treated every expiry as evidence that the saved
deadline had passed. TLC certified that early expiry was impossible. The
runner reached Early at 2,000 ms without calling the adapter.

[Two further programs](../04-bench/deadlines.test.mjs) changed a saved
cutoff. Extending an already expired deadline made the next check fresh.
Extending a live window every nine seconds kept the ten-second limit
ahead of the clock for 100 timeouts. The old model certified the opposite
safety and progress claims. These finite executions expose the wrong
transitions. A fair cycle in the revised model establishes the progress
counterexample there.

The [clock projection](../compiler/src/codegen_tla/clock.rs) now examines
the same branch data used for rendering. It distinguishes preserving a
cutoff from installing a new one. A queued deadline needs separate evidence
of equality, including survival across `stay`. Unknown updates leave both
branches open. Payout and the scheduler retained the link.

Restoring the old fairness condition, freezing the generation, losing a
reset and coupling an independent expiry each passed TLC on the changed
export. The [source checks](../compiler/src/verify/coverage/tests.rs)
rejected all four on both tested TLC releases.
