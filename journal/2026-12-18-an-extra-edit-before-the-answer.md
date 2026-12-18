# The shortest model path left out the edit

18 December 2026

The door can open only after a change at time zero, with the answer arriving a millisecond later. The model offered launch and answer. The running program needs an intervening edit. Trying more initial values on that same path cannot repair the missing event.

[Joint search](../compiler/bin/model/witness-admission-inputs.mjs) still starts on the model sequence. If it runs out of ideas before it runs out of budget, it now asks for other paths leading to the same final guarded reply. The [runner](../compiler/bin/model/witness-search.mjs) rechecks the complete requirement on a fresh store. A different committed history gets its own label. A requirement that forbids the edit still fails.

On [32 programs with a clock](../04-bench/automatic/witness-replay/live-matrix.mjs), the earlier search missed all 24 genuine openings. The revised search reproduced those 24 and preserved all eight exclusions. The independent SQLite sweep exercised 2,688 histories. The same total budget covers the original path and any alternatives.

A useful limit survives. Four edits fit the six steps when counted together with startup and the reply. Five need a seventh step. The [direct SQLite control](../04-bench/automatic/witness-replay/required.test.mjs) completes that longer history. The verifier leaves the example unresolved. This is why the report distinguishes a missing run from a proved exclusion.
