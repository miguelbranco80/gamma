# A timeout can be on the graph and still be missing

17 December 2026

The first audit looked uneventful. [Replaying all eight branching starts](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/start-paths-audit.mjs) added zero vertices, zero edges, zero view results and zero final tags across the four programs. For a test of creation those were the wrong counters.

The [scheduler](../04-bench/exp1-scheduler/scheduler.gamma) checks whether its deadline fits in an integer. One millisecond after the epoch, a window of 9,007,199,254,740,991 milliseconds is already too long. It finishes immediately, before queuing a child. A much more ordinary timeout later in the run had visited the same graph vertex.

[The control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/start-paths.test.mjs) builds a second TLC graph. Only the startup case goes to `Cancelled` in that version. The prior checks still match every terminal tag. Now the committed startup input reaches the graph comparison, and there is no matching initial decision. Two fresh SQLite instances produce different final states on the same input. Neither issues a request or timer.

I kept a separate count of matching initial vertices. [The replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-paths.mjs) uses the actual recorded argument and time and stops at the first committed decision. It assumes the existing graph abstraction. A matching vertex can still stand for many concrete values. This experiment also suggests measuring the effect of each additional check by asking which plausible wrong program it can now distinguish.
