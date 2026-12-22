# One accepted amount

16 December 2026

In the [original example](../04-bench/exp2-payout/payout.gamma), two approvals with identical contents can queue different amounts. Was the missing piece a language feature? We tried adding a field to the caller event and staying in the same state when its value differed from the starting amount. No annotation, invariant, example or other input to the verifier.

The first result was inconclusive. Our [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-search.mjs) spent its first few guesses answering one check twice. The abstract solver could also find a colour for a joined string without producing the spelling the helper accepts. Prefer routes with enough calls to answer, try the actual joins in equality comparisons and replay through the generated machine and SQLite. None of this changes what the solver can prove.

[All five payment fields](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/approval-amount.test.mjs) now agree for identical accepted approvals in this variant. Changing the check to a lower bound admits a different payment again. The same refused input can precede different successful ones in all three versions. Both a source-guided pair and an independent variation now exercise the earlier check replies.

There is one more distinction. A different caller input can reuse the same toy token. We kept that control, the original payout API and the open question of who supplies a trustworthy order.
