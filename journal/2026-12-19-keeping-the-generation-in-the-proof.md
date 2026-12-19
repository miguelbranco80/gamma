# Keeping the generation in the proof

19 December 2026

The existing [worker proof](../compiler/bin/core/Claims.lean) deliberately loses identity. It bounds the number of settlements, even on schedules where an unused reservation lingers after retirement. A stale answer could still be the only answer. Counting it once would miss the mistake.

I described one [outbox row](../compiler/bin/core/Outbox.lean) at a time. Fix the instance, attempt and operation. Keep the generation in the row and in the reply. Let the worker claim a pending row, start its adapter at most once, then cancel, settle or return an abandoned read to pending. The proof allows any number of resets. Starting from a pending row at generation *g*, every eventual settlement carries the stored generation and it must exceed *g*. A retired row stays retired. The transaction argument allows intervening rollbacks.

Forgetting the generation should recover the older accounting. An unused reservation has to go somewhere when its row leaves the active set. The simulation takes the old worker's skip step there. That small choice lets the existing bound prove at most one adapter call per write on the more precise histories too.

Lean checked the five statements without axiom dependencies. [Changing generation advancement, accepting an earlier reply, resetting writes, allowing another invocation or miscounting a call](../04-bench/automatic/core-protocol.test.mjs) broke the check. The proof leaves the eligibility of a reset open. It also needs the [independent observer](../compiler/bin/core/outbox.mjs) to put each concrete event on the correct row.
