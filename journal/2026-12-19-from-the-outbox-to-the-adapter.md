# How far does five travel?

19 December 2026

The program argument for Payout ended at five committed requests. The [worker argument](../compiler/bin/core/Claims.lean) already counted opportunities to call an adapter. It was possible to read both arguments without ever checking that the count used by one was the count bounded by the other.

The [generated theorem](../compiler/bin/core/counts.mjs) now gives the worker the exact issue count of the table path. I tried to feed it one extra request. Lean rejected the composition. Declaring the worker a reader and trying to keep the call bound also failed.

For the one continuous SQLite history described by the worker model, Payout can therefore start its write adapter at most five times. Writer can start its storage write at most once per batch. Each claim of a write consumes an opportunity permanently. Losing one before the call is possible. Both operations can settle a request without having reached their adapters.

The lookup is different. Reclaiming a read after a crash restores its opportunity. Five queued lookups can still bound five settlements, while adapter calls remain open.

These are statements about the linked projections. Establishing that the real runner respects each claimed transition and that a call leads to a particular recipient effect needs different observations.
