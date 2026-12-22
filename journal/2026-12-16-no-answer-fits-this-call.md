# No answer fits this call

16 December 2026

Every reply has a handler. Every reply rule admits some value. Can an issued command still have no possible ordinary answer?

We found one by changing a [payout test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/refused-replies.test.mjs) to admit `Posted` only if `n + n != 146250`. Ordinary examples did not hit the amount. A solver suggested 73,125 cents. For that actual request every typed `Posted` fails. We confirmed the handoff, the refused answer and the unchanged claim. In a separate run, after five seconds the job went to `Checking`. The finding concerns the ordinary reply. The rest of the application can still make progress.

It mattered how we ran this experiment. The worker can wait for sibling calls before reporting an error. We checked typed delivery at the SQLite boundary after the actual handoff. In a [two-call control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/refused-replies.test.mjs), the other call could finish the job.

Of [128 small programs](../04-bench/automatic/refused-replies-matrix.mjs), 30 had at least one such command. In twelve, the old questions about each guard in isolation were both open. The new evidence agreed with 1,024 real starts. The shipped examples yielded no new finding. The search is bounded and absence of a finding says little about untried calls.
