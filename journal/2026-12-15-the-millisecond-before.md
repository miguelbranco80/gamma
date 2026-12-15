# The millisecond before the deadline

A worker can get the deadline right and still deliver a timer early. The hint that tells a host when to run, the query that lists work and the statement that retires a timer are separate decisions.

The [restart probe](../compiler/bin/model/outcome-clock.mjs) begins at 1,000,003 ms. It runs the real setup through approval, closes SQLite and reopens three copies. In the first, the clock is one millisecond short. The pump has no work. A direct attempt to deliver the timer also fails, even with the correct identifier and the scheduled instant in the event. At the deadline and one millisecond after, each worker records one transition at its own clock reading. A duplicate fails. The probe stops at the transport boundary with a claimed request.

Both [runner edits](../04-bench/outcomes.test.mjs) leave the owner policy and the control result intact. Letting retirement look one millisecond ahead fails in the early copy. Making the search look one millisecond back fails at equality. The [independent reader](../scripts/verify-outcomes.mjs) also rejects a shortened deadline, a premature firing, a missing row and a missing late request.

These are deterministic probes under an injected clock. No conclusion about a real machine waking up by a particular time follows.
