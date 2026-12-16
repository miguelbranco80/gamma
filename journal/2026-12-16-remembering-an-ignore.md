# We meant to ignore the timeout

16 December 2026

A Gamma state can deliberately ignore the timeout of an outstanding read. An adapter can settle it after restart. The previous store asked the replacement program for a handler and refused to open the database when it found the same explicit ignore.

We wrote down the allowed changes between four ways of responding to an alarm and three ways of responding to a timeout. We tried each change at the same version and across a migration. The [test](../04-bench/automatic/upgrade-matrix.test.mjs) checked all 288 comparisons, including the 190 expected refusals. In the accepted pairs, we made four checkpoints around the two events. At `1e52e50` the store stopped on 35 of those 392 restarts.

Simply accepting the new ignore would also let a replacement discard an outstanding obligation. The [store](../runtime/src/sqlite-store.ts) now saves the explicit ignores alongside the state that made the decision. All 392 restarts succeeded. An actual handler replaced by an ignore still failed at both version boundaries.

An old database lacks this information. We retain its same-version alarm behavior. A migration depending on the missing evidence still stops. The change helps establish that an event remains covered. A replacement handler can still have different business consequences.
