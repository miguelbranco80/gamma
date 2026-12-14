# What counts as a completed search

I tried a synthetic report that paired the normal success message with ten states still waiting. The old `verify` reader looked for the message and a positive state count. The `compose` reader also searched for the text `0 states left on queue`. Ten ends in zero. Both tests would accept this contradictory output. I did not observe TLC itself issuing this combination.

There is a less artificial trap. In the successful runs here, TLC often reports an empty queue in a progress line before it finishes checking temporal properties. A truncated log could contain that line and no final totals. An ordinary failed witness search can also have states waiting when TLC finds its counterexample. We still need those counts to explain the result.

The [Rust reader](../compiler/src/verify/tlc.rs) and [JavaScript reader](../compiler/tlc.mjs) now require the final count after the completion message, zero waiting states, positive exploration and a successful exit without an error. The [tests](../scripts/evidence.test.mjs) cover incomplete and contradictory output. I checked the JavaScript reader against 128 saved logs from real runs, including both TLC versions. All 34 successful searches and 94 failures kept their classifications. This checks our reading of the evidence. It adds no new guarantee to the models.
