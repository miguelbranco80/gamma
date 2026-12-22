# Once constructed, the key can be carried

18 December 2026

A [restart regression](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/after-loss.test.mjs) went red after we started keeping joined strings in the projection. The bank got the same key. What changed was the explanation for why it must stay the same.

There are two ways to establish that. A command might build its key from the same arguments at every send. Or the program might calculate the key once and carry the result unchanged through every later branch. The second argument survives even if construction used data we can no longer retrieve.

I removed the whole list of expression hints for this check. The [loss proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/loss-proof.mjs) still established the equality for the immediate lookup, a subsequent lookup and the retry. Replaying the certificate gave `sat` and `unsat`. Sending the raw request ID in place of the key still loses the equality. Pi's two-part message still needs the other argument. Receiving another response at an identically named handler can invalidate it.

Across the 22 stripped programs, the split moves from 70 inductive and 16 expression results to 73 and 13. The same 19 answers depend on the next local reply. Two fields remain variable. This was a change in the proof method for three positions on one program.
