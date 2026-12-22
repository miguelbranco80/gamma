# Two ways to finish an inspection

17 December 2026

A van with no free racks gets an immediate refusal. With room for bikes it gets an offer. A driver who scanned early may already be waiting, so the inspection and the scan can both run in a single commit. Could this scan expire the offer?

The [first bike review](2026-12-17-can-the-van-take-two.md) lost the entire successful inspection. We had a proof that an early scan could not reach `Finished` in this way. We also had a run reaching `Finished` directly when the van was full. The checker expected the state name to settle both questions.

[Keep the reply branch](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-clock-advance-while-the-inbox-drains) with each exclusion. Now it is possible to prove that a queued scan cannot expire an offer and still show an immediate refusal. Repeating a mismatch can even replace the timer at the same due time when every scan runs on the reply clock and preserves the full record. A mismatch on a later call is a different question.

Across the original and sixteen edits we checked all eleven reply handlers and all three fields on the panel. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/exp12-transfer/reply.test.mjs) also queues a bad scan then a good one, reopens the database and checks what survives. This closes a hole in the explanation without changing what the crew's program does.
