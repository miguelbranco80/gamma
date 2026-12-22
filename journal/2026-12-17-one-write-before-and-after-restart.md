# Can a fresh run call the adapter twice?

17 December 2026

A cleanup organiser cares about duplicate texts. The first answer from the compiler was about rows in the outbox. The [exit tests](../04-bench/automatic/handoff/README.md#can-a-restart-send-the-same-text-twice) stop a real worker at four points. The same **Check phone** screen followed zero calls, a call with no save and a saved message.

A committed claim takes a write out of circulation. The worker can call its adapter at most once for that claim, even if its answer never arrives. [Lean checks the counting argument](../compiler/bin/core/Claims.lean) for arbitrary sequences. The six conclusions need no axioms. Four altered rules broke the audit. The mapping to the actual store and runner still needs independent tests.

[Review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/worker-calls.mjs) now uses this rule with the source limits. Across 46 tracked programs, 27 of 40 write methods have at most one call per fresh instance, one has at most five and 12 are open. This includes separate lanes sharing a method. The application author supplied no theorem.

Three separate experiments produced two saved messages. A program retry created a new attempt. Falsely declaring the text a read reused an attempt with a new claim. Restoring the worker while keeping the phone database reused even the generation. The report assumes one uninterrupted SQLite history and one recovery owner across restarts. The recipient needs its own evidence.
