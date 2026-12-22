# Which answer did we keep?

16 December 2026

The inline version of `enter Done(decide(x))` worked. Naming the answer on the line above lost it from the model. That would force a reader to choose between a readable decision and a checkable one.

A local binding now keeps the helper's arguments at the time it ran. A [saved reply](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/public-answers.test.mjs) makes the distinction visible. Save the answer, change the reply, calculate again and return the first copy. A branch can hide a binding and a helper can take a parameter with the same name. An unsupported replacement still stops an explicit check with `E0823`.

Two scratch comparisons covered 1,024 pairs of valuations with one or two saved results. All 2,048 model decisions agreed with SQLite. Flipping the saved field at the adapter changed 128 of 256 outcomes as expected. A separate [source check](../04-bench/automatic/witness-source.test.mjs) followed the original string even when a second binding gave it another value. The comparisons exercised 384 executions and replayed six solver certificates. An arbitrary result supplied by a caller is still outside this projection.
