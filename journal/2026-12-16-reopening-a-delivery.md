# Does the next attempt ID make sense?

16 December 2026

A valid order can still get a fractional attempt number. We tried it by creating a [payout](../04-bench/automatic/integer-admission.test.mjs), deferring approval, editing a stored number and reopening the SQLite file. The types of the actual order and answer never changed.

At `3367c48`, eight of nine malformed or conflicting edits reached an adapter. Six reached the simulated bank. A fractional generation already failed before dispatch. Two bad next IDs let the budget and compliance requests through before payment ran into trouble. In the other direction, a gap in unused IDs was harmless.

The [store](../runtime/src/sqlite-store.ts) now checks that a next number is positive and larger than every recorded attempt for the instance. It checks generations at claim, recovery and settlement. A previous worker returning a stale answer still gets the normal duplicate result. Checking a group happens before its first send.

All nine altered orders now stop before their first delivery. The unchanged order and the one with a gap both paid. This catches a broken relationship inside one store. It cannot identify a well-formed command that belongs to another order.
