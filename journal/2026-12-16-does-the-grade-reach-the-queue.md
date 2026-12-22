# Does the lost grade reach the queue?

16 December 2026

The solver found a value the old type accepts and the new one refuses. A service might never see it. In particular, an executable rule could reject the service answer before any handler gets to use it.

I made [the restart comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/validator-history.mjs) try that same number from an ordinary old start. Two different failures came out. With `Grade(73125)` in the old FIFO, the new release cannot reopen the job. With only the service call pending, the new release can take over the job but fails to accept the reply. Both ran successfully when a second copy of the same checkpoint reopened on the old release. A clean repeat is required.

A third program has to handle `Begin` before either history is possible. An earlier state ignores the grade. An ignored input did not count. When we added an old rule that disallowed the answer, the reply example disappeared. A pair of concurrent requests also stopped that particular search. The current experiment will not invent their delivery order.

[The check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#could-the-old-program-really-store-that-value) can now report a concrete change even when the ordinary upgrade sampler declines a program with a changed validator. The declaration check still reports uncertainty. Matching samples alone cannot clear it.
