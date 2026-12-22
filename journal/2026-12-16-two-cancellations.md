# Two cancellations in progress

16 December 2026

The [earlier camera example](2026-12-16-second-exposure.md) left one accepted command with no reply. The full Payout program does something else. Both cancellations can be live at restart and both can get a loss handler. Our check used to skip these histories entirely.

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/loss-samples.mjs) now follows the interrupted claim through its exact recovery event and the durable row that remains. In the Payout exercise, attempt 3 had its own reply and queued a new cancellation numbered 5. Attempt 4 led to number 6. Both examples are separate from the isolated restart count. A cancellation without a committed reply is recorded separately too.

I changed the claimed generation, moved the answer to a sibling and changed the final status. None kept the evidence. Another control changed a repeated exposure, including the handoff and recipient records so that the complete bodies agreed. The separate equality check still found the difference in the band.

On [22 entries](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/after-loss-corpus.mjs) these overlaps supplied examples in two further groups, reaching 33 of 39. This establishes what happened after an interrupted command. The intent of the next request remains a different question.
