# A wrong posting that survives two green checks

19 December 2026

I changed a single value in the migration from the first Payout to the second. Both the posting and the permit are strings. Using the permit for both made a legal record. The schema comparison succeeded. Launching both versions on the same inputs produced equal decisions and views. Even the new caller rules still accepted the previous proposals under the linked Writer.

What failed was the comparison of saved frames. A caller in Recording can already have a posting. A new launch never takes the path which destroys it.

The [release tests](../04-bench/automatic/core-upgrade.test.mjs) now require separate answers. I also changed a file imported only by the earlier build. Even a change that leaves the decisions alone invalidates the archived evidence. Otherwise a rerun could quietly substitute a different predecessor.

There is still a distance between preserving that string and preserving the caller. The ticket, the work assigned to the worker and the answers already returned live outside the frame. The [next discriminator](../03-designs/verification-core/changes.md#writer-partway-through-a-batch) is a restart after only the first of two callers has its receipt.
