# How to lose a required input without removing its action

The [input check](2026-12-15-enabled-inputs.md) starts with the requests pending in the TLC snapshot. Deleting the initial request made the corresponding replies unnecessary. The altered model passed in 18 states. Two other edits also passed. One kept a timer armed after it fired and another sent a successful response to the wrong state only when the deferred queue was empty.

The [second calculation](../compiler/src/verify/coverage/effects.rs) goes back to the table of alternatives built before the compiler writes the model. At creation it checks the first state, requests and timer. For each labelled step it checks the destination, operation names in the outbox and the timer's lifetime. It knows that entry cancels survivors, while a reply followed by `stay` retires one request. It does not depend on reading the right-hand sides of generated TLA+ assignments.

The [extended experiment](../compiler/src/verify/coverage/tests.rs) changes those three updates and also drops the outstanding request during an unrelated timer firing. Ordinary TLC completed all four searches. Both tested tool versions produced graphs that failed the new checks for the expected reasons. A mistake in extracting the branches themselves can still be shared. Concrete SQLite observations and independently chosen outcomes remain important.
