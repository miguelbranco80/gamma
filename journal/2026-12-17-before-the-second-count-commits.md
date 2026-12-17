# Can the second count survive a crash?

17 December 2026

Reaching the [stock posting](2026-12-17-a-real-second-counter.md) still left 33 missing answers across the frozen programs. Crash after dispatch and the application usually sees `UncertainCrash`. We needed a point where SQLite had a command but the adapter had yet to run.

We now interrupt the final caller inside the transaction and again just after commit. In the first case, deliver the same event again. In the second case, the duplicate must be ignored. The resulting rows must match. We use only two spare slots together after reserving places for the actual service interruptions.

An ordinary case already delivered `Count` in `Matching` under event ID `input-1`. It repeated the same badge and queued nothing. Matching solely by event and state would compare the new rollback to this unrelated commit. The [control](../04-bench/automatic/caller-crashes.test.mjs) checks both histories and keeps their original arguments and checkpoints separate.

On the [same 13 versions](../04-bench/auto-holdout/fresh/README.md#what-did-we-actually-interrupt), the worker now reaches accepted, rejected, timed out and uncertain answers for every version. This measures whether an answer occurred at least once. It tells us nothing about whether a rejection should save a receipt. The original independent business checks still matter.
