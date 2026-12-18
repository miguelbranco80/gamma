# A caller can stay silent for a month

18 December 2026

The [deadline search](../compiler/bin/model/forced-timer.mjs) skipped a machine whenever its interface mentioned a caller event. Removing a caller input from the search and removing the entire program from the search are different decisions. A timer can still fire without that input.

The [experiment](../04-bench/automatic/verify-evaluations.test.mjs) starts a count at zero. A timer 31 days later divides by the count. One version ignores a ping. Another stays in the same state. A third can finish successfully on a ping. All three previously passed a bounded progress requirement with an unresolved calculation. The fourth starts at ten.

The additional run now simply leaves callers quiet. The store reproduces the monthly division by zero on all three broken versions. Each job stops with `E0830` and retains the bounded control result. The repaired one passes. A successful alternative in the third program matters. The error shows one concrete way to fail. Claiming every exit must fail there would be wrong.

A regression test caught an irrelevant new run on the scheduler. Its three unresolved increments already need more attempts than a fresh store can issue. The deadline fallback now skips those out-of-capacity targets.

There is a separate blind spot with more than one pending job. The quiet run stops when it must choose between a read and a timer. In a small example the existing [exit proof](../compiler/bin/model/blocked-exits.mjs) already rules out every successful escape. The CI progress check needs to use that evidence when the declared promise actually requires an exit.
