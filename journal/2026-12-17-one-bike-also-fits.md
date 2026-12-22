# One bike also fits

17 December 2026

A request for four with two empty racks has at least three answers.
The program can offer two, offer one or decline. All three respect
the two ceilings. The [first bike reading](../04-bench/exp12-transfer/README.md#first-reading-at-7e6d9f4)
showed the cost of asking readers to work that out from scattered
inequalities.

Try to disprove the stronger statement. Introduce a fresh arbitrary
integer. Can it fit when the handler refuses the job? Can it beat
the quantity the handler chose? Check the chosen amount too. The
compiler now proposes a short rule and tests it against every route
of the read decision. A version that always offers one on success
defeats the original rule.

I first recovered 26 of the [28 depot rules](../04-bench/auto-holdout/supply/README.md#which-loads-can-the-dispatcher-actually-offer).
The two misses mattered. One program checks that stock exceeds eight
and then forgets to subtract eight. Another adds three before rounding
down to stacks of six. Keeping those operations distinct recovers
both. SQLite offered twelve from twelve in the first and twenty-four
for twenty-one free places in the second. The original declined and
offered eighteen respectively.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/quantity.test.mjs) include 357 fresh
bike decisions and 92,664 combinations for the separate integer
calculation at the depot. They also change a reply at the store.
The proof covers the offer before deferred scans run. Next verify
which quantity actually leaves in the order. The company still
chooses how many crates to keep.
