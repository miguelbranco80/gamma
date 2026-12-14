# One hundred and eleven snapshots

I wanted to check the [combined worker](../04-bench/exp7-pi/driver/model/README.md#does-sqlite-agree) against the SQLite runner. Comparing final states alone would miss a timer dispatched after a command it was supposed to cancel.

I grouped 1,006 reachable model states by the scheduling facts visible to the runner. The [replay](../04-bench/exp7-pi/driver/model/conform.mjs) independently walked the compiled machines to obtain application histories, started live calls with held adapters and set up claim combinations in SQLite. All 111 distinct online projections agreed on the wake kind, first phase, sends, steps and next projection. Another 185 deliveries agreed too. The projection forgets how the host arrived at that sweep.

Three edits produced mismatches. One sampled the clock too early. Another reclaimed a live write. The third sent a found receipt to review. Changing only the payment ID passed every Payout comparison. Both clients returned Paid. Reading the actual request caught the wrong ID.

This is a useful regression gate. I would describe it as finite correspondence for the chosen observations. I would still keep the process tests and the external ledger. The next risk is reporting a proof about these observations as a proof about everything the worker does.
