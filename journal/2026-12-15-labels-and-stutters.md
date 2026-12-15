# The real Ping failed and an invented Pong passed

I took the [scheduler](../04-bench/exp1-scheduler/scheduler.gamma) into Draining with a cancellation. Sending Ping committed an unchanged snapshot. The state explicitly ignores Ping. Replaying the SQLite trace in TLC failed. Replacing Ping with the invented tag Pong passed.

There were two reasons. Ping had a handler in Running, so replay could use only the action from Running. Pong had no handler at all, so a catch-all branch accepted any unchanged snapshot. A full graph comparison of state pairs alone would also have failed to distinguish these traces.

The [event relation](../compiler/src/codegen_tla/relation.rs) now builds the next steps and the replay cases from one ordered list with source locations. The [regression](../04-bench/exp1-scheduler/tests/trace-validate.test.ts) requires exactly the opposite answers. The clock marker uses an at sign to stay outside caller names. A declared ignored caller input can leave the state unchanged during trace replay. Adding it to the ordinary next steps would mask deadlocks. Replay of a queued item still has to remove it.

The two benchmark suites passed 18 tests, including the clock, dropped outbox and timer controls. This exercise checked particular labels and traces. There could still be an event missing from both lists, or a present action disabled by the wrong guard.
