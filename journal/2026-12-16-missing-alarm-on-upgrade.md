# The clock that fresh starts always had

16 December 2026

The [release experiment](../04-bench/deferred-timers.test.mjs) starts an instance and lets its alarm fire. Version one ignores that alarm and waits for a caller. Version two changes the handler so that the alarm always finishes the job. TLC establishes progress from a fresh start of version two. Both versions declare the same timer. Upgrading the waiting instance used to succeed and leave it blocked.

A small observation is enough to catch this. Every entry into a timed state starts a clock. The only way to lose it there is to process the firing without entering a state. If all firing paths enter, a saved instance in that state requires a live clock. The [decision module](../compiler/src/decision.rs) derives this directly. The release comparison considers every old branch, even if the condition for a `stay` cannot occur. The runtime sees the actual timer rows and only needs to check the instance in front of it.

Both old `ignore` and old `stay` now fail the unsafe upgrade. The control with an armed timer upgrades successfully on dispatch. This required no user-written formula and no change to the language. The result covers a specific structural invariant. Arbitrary progress statements about snapshots imported from another program still need their own evidence.
