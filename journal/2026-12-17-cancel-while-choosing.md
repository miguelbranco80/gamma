# When can cancellation still prevent a write?

17 December 2026

A volunteer organiser could already read one example where choosing too early had no effect. It left a second question. Could cancelling before choosing a route still leave the captain with a text on another path?

[Walk every handler exit](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/caller-actions.mjs), including both sides of a condition and all the ways back around a loop. Mark every state that could follow a write. A state outside that set cannot have an earlier write. Reverse the walk to rule out future writes. In the [cleanup program](../04-bench/litter/README.md#is-cancellation-still-possible) cancellation stops the plan from either early state. Choosing while ready queues the only write. Once texting starts, both inputs are ignored.

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-organiser-still-cancel) found 16 such tables across 46 programs. It checked 248 handler exits. Of 93 active combinations, 19 stop before any write, 59 ignore the input, four queue a write and 11 have other effects. The independent SQLite runs exercised 64 combinations. The brief form needs a complete table with examples, including every ignore.

A fresh reader of 18 anonymous reports found all ten known Gamma departures and left the host error open. They read “no writes” as possibly referring only to the cancellation step. The brief now says the stop comes before writes. This is a small follow-up on an already tuned application.

This is conditional on a new input committing on a fresh instance. A declared read that secretly writes breaks the inference about the outside world. That [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-actions.test.mjs) saved a message before cancellation. Deferrals, emissions, keyed replies and local calls remain outside this table.
