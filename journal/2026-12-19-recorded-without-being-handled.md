# A recorded input can still be ignored

19 December 2026

The [timer races](../compiler/bin/core/races.mjs) were comparing final states and commands. To use either run as evidence for ordinary contracts we had to distinguish three outcomes for the losing caller.

When `Cancel` goes first it can be handled. When `CheckTimedOut` goes first the same input reaches `Draining`, where Payout ignores it. SQLite commits a new version even then. When `ApprovalExpired` goes first Payout terminates and a subsequent `Approve` can produce no decision at all.

The [control](../04-bench/automatic/core-races.test.mjs) asks to see the timeout, asks to see a handled cancellation and tries to exclude expiry. Only the four caller-first cancellations supply that witness. The alarm-first runs demonstrate both kinds of timeout. The candidate exclusion fails in four runs. Each order has to fit one path through the independently checked schedule.

Treating every stored step as handled would give the wrong evidence. Dropping ignored inputs without a check would hide state changes. The [reader](../compiler/bin/core/history.mjs) permits an ignored caller to leave the model in place only after checking the input kind, absence of a handler and the projected store contents. Editing the pending work in that version fails the comparison. This still leaves the owner to decide which side should win at a deadline.
