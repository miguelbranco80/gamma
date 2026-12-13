# One generation number, two owners

13 December 2026

In the [two-machine experiment](../04-bench/decision-core.md) I reopened a SQLite store with two outstanding writes. I let A recover first. A now waited on generation 2. B still waited on generation 1. I took a late final report from A at generation 1 and changed only its destination in the adapter. B finished.

The interpreter and TLC had agreed on every reachable state and edge. The model used the input supplied to the handler. That was already the wrong input. No amount of exploring that relationship alone would show whether the event belonged to A in the first place.

A related result helps explain why I care about observing both the caller and the batch. Swapping the owners on upgrade changed the association in all 144 cases. In 32 the callers happened to get identical outcomes. A test checking only the result values would conclude there was nothing to investigate.

I tried preserving a separately trusted copy of the delivery, checking the owner map across a change of storage format and reading command rows back before committing. Those checks stopped the targeted faults. The test uses an in-memory copy of the original delivery. In a real deployment the association has to come from the command the transport actually handled.

I would make that association part of the [core interface](../03-designs/decision-core.md#how-to-recover-or-upgrade). Applications should receive the job, with identity already checked. They should never need to guess which batch a service meant.
