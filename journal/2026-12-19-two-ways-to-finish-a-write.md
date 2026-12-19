# Two ways to finish a write

19 December 2026

The [radio scheduler](../04-bench/auto-holdout/radio/app.gamma) looks up a slot if a booking times out or its result is uncertain. I could see the lookup in the outbox. I couldn't get the runner to answer it. The solver kept choosing an air time at which the booking had already expired. The real runner intercepted the attempt before it got to the adapter.

I tried preferring commands issued before their cutoff. That reached the lookup and its reply on the first replay. Then I changed the cutoff to `now`. The search exhausted its retries asking for an ordinary answer to an expired booking. It reported zero calls correctly and missed a real settlement.

The [search](../compiler/bin/core/evidence.mjs) now also tries an expiry as the last settlement and keeps an unrestricted attempt available. This affects sample selection only. The [test](../04-bench/automatic/core-programs.test.mjs) checks one issued booking, no adapter entry and one committed expiry after the change.

The same question on Payout, without any extra requirements or the contract block, now has examples at all three boundaries. The runner saw five payment calls, five payment settlements and five lookup settlements. Each maximum has its own trace reference. A read may have more calls than settlements after a restart.
