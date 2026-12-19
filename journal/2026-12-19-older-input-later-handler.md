# The older input can run second

19 December 2026

In the [field recall machine](../04-bench/exp9-field-recalls/main.gamma), a move can arrive during a dispatch. The response releases that move. TLC repeated the pattern. Our SQLite test could demonstrate each transaction separately and still failed to reproduce the whole prefix. It assumed a single group per history.

The [runner](../compiler/bin/core/group-run.mjs) now records the scheduled arrival and the consuming decision separately for each input. It uses one database for the whole history. A notification is checked against the state visible after its own transaction. In three turns of the actual model loop, the detector matched all eleven decisions. Stopping during the third release on a shorter test history preserved revision eight, two earlier releases and one unhandled move through reopen.

A [second control](../04-bench/automatic/core-defer.test.mjs) puts an older message in the queue whose handler becomes available only after the second message runs. Both arrival orders produce identical decisions. Constructing an inbox from the order of consumption quietly picks just one order. The test now checks both orders and reads the actual stored payloads before release. Re-deferring an input within the same transaction leaves its handler pending.

This is still a finite prefix comparison. In particular, three successful releases cannot establish an infinite fair history or set a limit on the backlog.
