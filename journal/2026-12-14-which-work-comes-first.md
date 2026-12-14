# Which work comes first?

With both a due timer and a pending write, the old wake reason pointed at the write. The pump would first deliver the timer, which could cancel the write. The host that simply pumped was fine. A second scheduler trying to interpret the reason could make the wrong decision.

The [store](../runtime/src/sqlite-store.ts) now asks in sweep order. It shares the conditions for pending work, lease loss and due timers with the corresponding actions. Each phase reads again. Using the first snapshot as a list of authorized actions would have sent the cancelled write.

I checked [72 combinations](../runtime/tests/eligibility.test.ts) against expectations expressed in fixture values, including a previous boot, the exact lease deadline and a timer one millisecond in the future. Each run also forced a sweep regardless of the advice. No disagreement. A separate cancellation case checked zero sends.

Sharing selectors still requires an independent clock test. In the [compiled parent](../04-bench/exp7-pi/driver/eligibility.mjs), sampling time a millisecond early on one path split advice from delivery. Making the shared comparison strict kept both answers identical and wrong at exactly 30 ms.
