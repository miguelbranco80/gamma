# Can all 454 questions have answers and a number still be wrong?

17 December 2026

Yes. In [payment v2](../04-bench/exp4-payments/payout-v2.gamma) we made the ledger entry show the bank posting. The task still returned the correct evidence. Both programs answered all 50 questions. The new [source check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-local-proof.mjs) said exactly what the edited program does. It reported `v2.entry = Some(input.posting)`. Reviewing the edit alone gave `ANALYZED`. Comparing versions produced `CHANGED` with `"entry-1"` becoming `"value-1"` on a committed ticket.

For the publisher we separated two constructors inside one returned expression. Both carry the same revision. Only the accepted bit chooses the public label. We checked the complete payload against the wire type even for fields omitted from the screen. Each case needed a real Writer delivery. Mixing two otherwise valid reports from different Writer builds failed.

The first 49 programs now have [454 answers in 144 complete groups](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-complete-coverage-catch-a-wrong-ledger-entry). Only 28 have both replies and views. Four answers require fresh instances. Fixed literals account for 123 without needing separate histories. The 12 questions on the sprint desk are separate.

That finishes a useful denominator we chose before filling it. We developed the checks on this set. The next useful test is whether a new application or a human reviewer benefits. We should also ask how often the conditions behind those equations fail, starting with whether the read itself succeeds.
