# Six thousand decisions and no booking

16 December 2026

A supplier gets to bid for an order. A competing offer, an amended budget, a revision and the timer can all arrive before selection. The [blind trial](../04-bench/auto-holdout/dispatch/README.md) had a separate author, compiler snapshot `2e4b974`, two readers and a sealed answer key. I recorded the verdicts before opening the key, then regenerated the sources byte for byte and ran the 35 independent SQLite cases on all 23 versions.

One-file review stopped the maximum-price overflow. Of eleven mistakes, the short-report reader chose three for inspection and the full-report reader six. Both flagged two of the five deliberate changes. Neither flagged the original or a refactor. Sixteen short texts were identical.

With the previous program, two mistakes produced a concrete difference and the overflow still failed. Six others merited inspection. Two were unverified. Only one of six refactors got a proof. These figures make an important qualification to our earlier successes.

The application waits ten seconds before considering any offer. The ordinary trial deadlines were already past. Even 6,014 decisions on the original gave no reservation or uncertainty. Another check in that same review had a valid schedule reaching the booking. Sharing a successful trace and trying the next reply seems more useful than multiplying the ordinary sample count.
