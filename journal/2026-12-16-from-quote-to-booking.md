# From quote to booking

16 December 2026

The print desk waits ten seconds before making a choice. We had run 6,014 decisions in the original without seeing the booking. Its [requirements](../04-bench/auto-holdout/dispatch/requirements.md) made clear how little of the question that answered.

Two things were going wrong. Most of the examples picked a pickup deadline inside the first hundred milliseconds. The solver could propose a later one, but it was busy comparing the many fields in the first two replies. One version also needed both offers. Finding a single eligible bid was insufficient.

The [second pass](../compiler/bin/model/answer-replay.mjs) asks about missing destinations separately. It prioritizes replies that change saved data. Suggestions still have to run on SQLite. To use those examples in the model check we needed a correspondence between a permanent timer number and its position among the remaining alarms. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/answer-timer.test.mjs) fires timer two from slot one, then changes each part of that correspondence.

Across 122 saved reports this produced 61 more examples, 15 in the locker group and 46 at the print desk. Both booking outcomes now appear on all 23 print desks. This includes the release accepting a bad order. Coverage alone cannot tell an editor which one to ship.
