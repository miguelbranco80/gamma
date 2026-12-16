# An old alarm and a new alarm

16 December 2026

Consider an alarm that fires while its handler is deferred. Entering the next state arms a new alarm with the same name. When the old one is replayed, which clock should it consume? The first timer has already fired. The new one must survive a `stay`, and a further `enter` must reset it.

[SQLite](../runtime/src/sqlite-store.ts) now retains the timer ID and the original due time even when a low-level caller omits the time. Replay and upgrade look for the matching fired row. We refuse a legacy buffered firing whose identity cannot be established. This is a real compatibility cost.

The [finite model](../compiler/src/codegen_tla/timers.rs) now covers two deferred callers and two firings in one ordered queue. Skipping a possible third firing would silently remove a way to make progress. We return `E0817` with the path to that boundary. The [controls](../04-bench/deferred-timers.test.mjs) follow labelled edges in lockstep with SQLite, including two old firings followed by a third active generation.

The automatic summary itself initially got this wrong. It treated a replay whose name matched the armed timer as a fresh firing. A [separate regression](../04-bench/automatic/progress.test.mjs) now distinguishes reset, cancellation and actual firing. All 22 earlier model runs retained their request bounds.
