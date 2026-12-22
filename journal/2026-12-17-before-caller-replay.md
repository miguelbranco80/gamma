# Which reply state did the client see?

17 December 2026

The four missing handlers in the [remote inventory](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-reply-state-survive-commit) had something in common. The reply could enter an approval state and run an earlier caller before the transaction returned. Printing the reply's assignments as the final state would have been misleading.

I kept the solver question small. What does this matching reply do, assuming the transaction commits? The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-fifo.mjs) also follows the possible destinations under caller replay. The [runner](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-fifo-run.mjs) tries two distinct earlier inputs with each direct history. A missing required history leaves the row open. The report labels these final states as SQLite examples.

In [Payout](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-fifo.test.mjs), two rejected approvals left the timer active. A later valid approval in the same queue cancelled it and queued the bank request. Both runs showed the same public result. The Scheduler completed and retained the second approval. [A separate control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-fifo-controls.test.mjs) cancelled a quote in the very transaction that issued it. Reversing stored callers broke the check.

Running `node 04-bench/automatic/remote-audit.mjs "$(mktemp -d)/audit"` checked all 359 explicit remote handlers across the 53 current sources. All 359 archived solver runs repeated. The 434 direct histories and eight buffered histories still leave a stronger question. For arbitrary earlier callers, which of those effects must make it to commit?
