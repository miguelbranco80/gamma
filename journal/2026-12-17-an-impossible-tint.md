# Where did the other two answers go?

17 December 2026

On a clean run of `npm run verify` the paint desk lost a useful answer. I could repeat the failure with `node --test 04-bench/automatic/reply-assignments.test.mjs`. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-assignments.test.mjs) changes the acceptance criterion to a negative reading. Both measured values are natural numbers, so no accepted reading can take that exit.

The [partition check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-rules.mjs) correctly issued four queries. Retint and Retry each need an example. SignOff needs a proof that its path is impossible. The final query checks the whole partition for omissions, overlap and wrong assignments. The reply reader still expected three answers. It suppressed the entire table including the two feasible alternatives.

The [reader](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-assignments.mjs) now keeps the index and line of each excluded exit with the sealed evidence. I checked the solver script, changed an index, changed a line, and removed a result. Each broken record lost its summary. A fresh SQLite execution with both readings zero committed Retint with a public worst reading of zero. Missing samples for feasible routes still leave the result open.
