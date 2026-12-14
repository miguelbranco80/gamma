# A timed request can always get a prompt answer

I revisited the [stalled publisher](2026-12-14-a-read-once.md). Every Git call had completed promptly. The earlier model could still insist on a timeout. It tracked a pending operation across attempts, so it treated each new attempt as a continuation of the old wait.

I changed the generated fairness condition for ordinary remote operations. While the operation remains available, assume some reply arrives. Group all of its answer tags, including timeouts. The faulty worker still passed.

The second mistake was in the state abstraction. Weak fairness in TLA+ counts a step that changes a modeled variable. A reply and replacement request could leave the worker in Applying with the same operation outstanding. To the model that looked exactly like doing nothing. It still demanded a different answer to make progress.

[The exporter](../compiler/src/codegen_tla.rs) now toggles a bit when a handler reissues that same operation in the same state. The isolated check reports a cycle through Moved. The unchanged worker passes. The independent policy gives a shorter explanation of the same implementation mistake.

[Two controls](../04-bench/rounds.test.mjs) edit only the disposable model. Restoring the forced timeout alone gave a clean run in 14 states. Keeping all replies but hiding the bit on the repeated apply also gave a clean run, in 12 states. Both mistakes matter. I still want to check what happens to the separate progress assumptions on replies that close handles.
