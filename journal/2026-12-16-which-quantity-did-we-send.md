# Which quantity did we send?

16 December 2026

An invoice divides by `units - rate`. A reply check already refused `rate == requested`. Gamma could show the division was safe if we wrote `rate != units` instead. That was a bad reason to rewrite a perfectly useful rule. It knew what the program sent.

For a fresh remote reply we can introduce a [separate earlier decision](../compiler/bin/model/request-alternatives.mjs). Any one of the issuing commands has to fit, including commands issued by a retry or by this very handler on a previous turn. The earlier event, saved values and time can all differ. A shared name implies nothing. Keep the whole request together.

The [two-field test](../04-bench/automatic/request-alternatives.test.mjs) can put the relevant quantity into either argument on either branch. For nine of the sixteen programs the division was safe. The proof found all nine. The other seven produced 56 arithmetic failures in a grid of 2,592 SQLite executions. The same test deliberately removes a field and exceeds the send budget. Neither incomplete argument earns a proof.

For the [public ticket](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/admitted-replies.test.mjs) we kept both reply rules and changed just the value requested. When the service must return something different from `"Pending"` we can now separate the results. Request `"Leave"` instead and the same rules allow a terminal `"Pending"`.
