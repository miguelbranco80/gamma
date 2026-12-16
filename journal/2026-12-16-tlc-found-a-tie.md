# TLC found a tie

16 December 2026

The [timing desk](../04-bench/automatic/timing/safe.gamma) compares two readings. The lower time wins. We [wrote down the expected behavior](../04-bench/automatic/timing/EXPECTATIONS.md) before the first check, then ran eighteen schedules for each version against SQLite. Both the original and a rewrite gave the right results. Each of nine wrong edits broke at least one schedule. Comparing against the original caught all nine. Reviewing the candidate alone stopped two.

Changing `a < b` to `a <= b` gave lane 1 every tie. TLC still found a trace to Tie. Its model left the data comparison open. In the same run, a source proof showed no fresh instance could reach Tie.

The [new check](../compiler/src/verify/witness_source.rs) keeps that trace and reports the contradiction. A public answer might name several states, so we have to exclude all of them. The [controls](../04-bench/automatic/witness-source.test.mjs) show why an impossible trace alone is insufficient. A real answer can be reached through a different route. And one reachable state may still hold two results, one of them impossible.

Two more edits exposed a separate weakness. Thirty-two pairs of schedules missed an error confined to particular readings. Both the [SQLite playback](../04-bench/automatic/timing/play.mjs) and a comparison against the old release found it.
