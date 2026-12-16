# Split the handlers

16 December 2026

One author changed a handler for two failures into two handlers containing the same code. A switch still chooses exactly one body. The [old comparison](../04-bench/auto-holdout/field/first.json) left the change unverified.

The [proof pass](../compiler/src/refine/normalize.rs) now checks the event keys are disjoint before separating the cases. It compares the complete checked decisions including any effects. The order of statements inside a handler stays significant. Another rule handles an update to a validated record spelled out as a new record with the untouched fields copied. It preserves the order in which the updated expressions run. Copying a different field must still fail the comparison.

In [a separate service](../04-bench/automatic/refine-cases.test.mjs), changing the shelf on a loan record affects what gets saved. Rebinding a local value after an emission can also change the result. The tests run these programs against SQLite and check that the changed versions receive no equivalence proof.

This first set proved three of the eight intended rewrites. None of the eighteen faulty edits or four deliberate changes acquired a proof. The comparison still concerns fresh runs under common inputs. It assumes nothing about what an external service does with an emission.
