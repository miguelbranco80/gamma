# Only the clock advances

19 December 2026

Suppose the host were to wait until the suggested time. What could it miss before then?

The question needs a restriction. A caller can add work, an adapter can release a lease and the process can restart. All three change the answer. Hold the rows, the boot and the active reservations constant. Let only the clock advance.

[One Lean law](../compiler/bin/core/Wake.lean) defines when each operation would be eligible. A separate scan computes an answer. The proof covers arbitrary finite lists and signed integer times. If blocked, nothing becomes eligible by waiting alone. Otherwise some job is ready now or at the reported future instant, with no earlier eligible job in the latter case. The signed order lemmas use propositional extensionality, which the audit records.

The [generator](../compiler/bin/core/wake-law.mjs) keeps the reported answer in the theorem statement. Moving it a tick in either direction fails. Treating a previous boot as current or protecting a different generation can fail too. The numerical theorem leaves priority and names on ties to the executable checks.

Payout's 462 observations gave 176 distinct statements. The linked Writer profile gave 26 for 103 observations. A [single alarm](../04-bench/automatic/core-cli.test.mjs) with no outbox is enough to use the same argument. These figures measure reuse. They say nothing about how long a real host takes to wake.
