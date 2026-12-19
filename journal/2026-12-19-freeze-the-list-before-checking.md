# Freeze the list before checking

19 December 2026

A list of successful proofs leaves an uncomfortable question. Did an operation disappear between finding a bound and invoking the proof checker?

The [sweep](../04-bench/automatic/core-sweep.mjs) now runs the ordinary review first. For each primary program with any bounded operations it asks for a second review with Lean. The second run has to reproduce the program, table and ordered list of bounds, with a checked theorem for each. A failed second run leaves the first count intact and fails the audit.

Locally I ran all 72 programs with linked callers, temporal checks, nondecreasing time and `--audit-bounds`. Of 143 operations, 51 had a reachable charged loop in their projection. The remaining 92 limits in 50 programs passed the audit. The 1,934 prior question results were unchanged. The 291 recorded histories matched 1,439 decisions. Stopping when a prefix already answers its question shortened two programs' traces.

SQLite reached 91 limits. The last was [Writer](../04-bench/exp4-payments/writer.gamma) on its own. The sweep resolves a matching worker for a task. It never invents a caller for a worker. The [paired CI run](../scripts/core-checks.mjs) reached the missing single storage write. Neither the path theorem nor the concrete history measures how many writes took effect at storage.
