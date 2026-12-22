# The only timer failed

18 December 2026

The routing machine has one timer. After one second it dispatches. The bounded liveness check passes. In a fresh SQLite runner a legal start leaves that timer due through a restart. Each attempt throws before the decision commits. Two seats on the same route work, and zero seats on another route work, too.

The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluation-text.test.mjs) shows what went missing. A scalar query could choose zero seats. It had no reason to choose the two strings whose joined spelling is `coast-rapid`. The generated decision took the other branch. We already had a [way to split a compared literal](../compiler/bin/model/text-splits.mjs) for a different search.

[Expression replay](../compiler/bin/model/expression-replay.mjs) now tries those pieces after the ordinary assignment fails to reproduce the error. The runner supplies the timer. A second case needs a value from an earlier caller. A third needs an external reply and stops at a guard when that reply is forbidden. A proposed split has no authority to waive validation.

This closes one route to a concrete failure. The model still describes a control transition without establishing that every calculation on the way can finish. Keep the evidence separate.
