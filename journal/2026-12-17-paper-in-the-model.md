# A stock report finds a missing model check

17 December 2026

[PrintDesk](../04-bench/auto-holdout/measure/app.gamma) needs paper for a
one-page job. The stock report is for the right job and press, but reports
zero reams. SQLite finishes in `Short`. Our graph review said that no
execution sample finished there. The two checks used different sample sets.

We now [feed the inputs back](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-paths.mjs)
after ordinary and reply-directed sampling. The generated machine still
has to make its own decisions. The TLC graph must admit them along one
continuing path. A timer ID in SQLite can differ from its position among
active timers. Two earlier caller events replayed at the same dispatch do
not create two extra public reads. An expiry committed immediately after
an alarm is a separate input.

I ran the [paired audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-paths-audit.mjs)
across 48 programs with the graph held fixed in each pair. Fifteen
programs supplied 70 examples, all replayed. The extra 207 decisions
reached ten additional possible edges and three additional vertices.
Only one more ending appeared, `Short`.

To check the value of that one ending, we [changed the model](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-paths.test.mjs)
to enter `Expired` there. The earlier samples missed the mistake.
The event example reproduced a mismatch on a fresh build. A second
[control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-fifo-paths.test.mjs) catches a
different edge on the last buffered input. These are falsification tests.
The checks still share a compiler and omit parts of the runtime.
