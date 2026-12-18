# Which promise is still pending?

18 December 2026

A live order reached `Holding` and could never successfully leave. The first extension asked if that state itself triggered a progress requirement. This misses a common reason to care about progress. Acceptance happened earlier. Does the system ever finish what it accepted?

The [new control](../04-bench/automatic/verify-reached-exits.test.mjs) puts two promises on `Accepted`. Reach `Checking`. Eventually reach `Closed`. A short path into `Holding` never passes through acceptance. A longer path commits `Draft → Accepted → Checking → Holding`. The handoff promise is satisfied. Completion is still owed.

Gamma now uses the tag requirements to look for a relevant history. The [compiler](../compiler/src/verify/evaluations.rs) checks the actual sequence independently against each formula, working backwards until the goal could have held. It reports only the outstanding completion. The separate calculation still has to rule out **all** ways of leaving `Holding`.

Two controls emphasize how easy it is to count the wrong evidence. An order that throws before commit never reaches the state. An answer to another claim generation cannot establish arrival either. Both stay out of the evidence.
