# A receipt from another station

16 December 2026

Two [readers](../04-bench/auto-holdout/brief-second.json) saw that a lookup handler read the track and ignored every other part of the receipt. Both treated that as a question. Could we show what happens to the operator?

The [old search](2026-12-16-one-receipt-two-answers.md) could follow a whole argument. The console took one cue and the lookup needed two strings from inside that cue. A matching field name or two empty strings could easily give the wrong pairing. We now ask [the source checker](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/loss-proof.mjs) which earlier field supplies each argument. We require a single match per argument, then check actual types and values as well.

We tried the same hypothetical receipt before and after a timeout. Change just the station and the immediate reply says “Check the console” while the lookup says “Queued”. Restoring the station leaves both at “Queued”. Only one of the [17 programs](../04-bench/auto-holdout/radio/README.md#same-station-after-a-timeout) showed a discrepancy in its public answer.

Another edit used the track as the lookup key. The simulated service can return a matching cue anyway. The receipt test cannot settle that question, even with detailed evidence of how the lookup was constructed.
