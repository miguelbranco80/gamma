# Two orders, one decision sequence

19 December 2026

Payout calls Budget and Compliance together. I took the run with sixteen committed decisions and removed three scheduler edges. The altered graph could hand off Compliance before Budget but could never do the reverse while both were reserved. The [decision matcher](../compiler/bin/core/history.mjs) still found a path through the same sixteen rows. The [SQLite log](../compiler/bin/core/outbox.mjs) showed Budget had actually gone first.

This was a discrepancy in the coverage we could claim. The decision check explicitly allowed any compatible intervening worker activity. Matching one path through all decisions is necessary and still permits a different order of handoffs. Even the new per-request proofs are insensitive to the order across two independent requests.

Keep the revision of the envelope at each worker action. For a claim the [instrumented store](../compiler/bin/model/measured-store.mjs) records the whole reservation group and the trigger records the revision when each row changed. For a handoff retain the request, generation and available clock sample. Record a restart between connections even when the envelope revision stays the same. The original histories showed a further wrinkle. The pump can claim and invoke the newly issued request *after* the final decision. A matcher that stops at that decision would lose a real observation.

These observations belong to the common replay driver. They are available to standalone machines, tasks and workers. No application code or production table has to maintain them.
