# What happens if I choose early?

17 December 2026

One small edit in the [cleanup program](../04-bench/litter/README.md#choosing-too-soon)
changes what happens to a route chosen before the desk has counted
the volunteers. We kept the initial command and the service reply
identical. We moved the choice across that reply.

The original ignored the early choice. In h05 the next commit consumed
the choice and queued a text. The phone adapter had received no call.
The other 18 versions behaved like the original for this example. In
the [locker example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/early-inputs.test.mjs) the
corresponding change was deliberate. Detecting the difference does
not establish which ordering the owner wants.

Both histories ran in SQLite. We compared the full deferred queue,
timer state, calls and public values with generated decisions including
their intermediate steps. A [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/early-input-review.test.mjs)
that dropped a saved input made the command fail. A missing executable
pair leaves an open question. The examples include both confirmation
orders in the payment workflow.

In the first integration a new example pushed two older warnings about
a receipt and a recurring alarm out of the short report. Both tests
failed. We now preserve those before adding the early input example.
Space in the report is a real constraint on what one can learn from
a single reading.
