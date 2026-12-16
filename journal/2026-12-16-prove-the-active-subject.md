# Which caller owns the next write?

16 December 2026

A release can tighten a rule by requiring a write to contain the assigned subject. Both a typed payment and a typed batch are easy to generate independently. A mismatch between the two is only interesting if the old Writer could have produced it.

The [assignment proof](../compiler/bin/model/guard-queue.mjs) guesses which fields might still refer to the current subject. It then has to justify them on initialization and every old decision. Before a reply, a retry still belongs to the first caller. After answering and advancing the queue, a request must agree with the caller who remains. If a branch can retain an old request across that advance the argument is insufficient.

For the five newly translated request rules we can exclude rejection of the old commands. Each [script](../04-bench/automatic/upgrade-guards/queue-proof.test.mjs) has four checks. There must be a starting assignment. No covered step may break the inferred equalities. An old exchange must be possible. No such exchange may fail the new rule.

Controls retain a stale subject on one route, including a change visible only to a second caller. That loses the proof. Real queued callers also distinguish the edits. Together with earlier rules this covers 24 of the 28 restrictions in the survey. Four are about replies. The command can belong to the right caller and a service can still answer with a receipt for someone else.
