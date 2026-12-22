# Which clock timed out?

16 December 2026

Two readings can start in one pump. One returns a weight and the other times out. The first answer does nothing to the second request's clock. The paired search used to start a new interval at the previous answer, so it missed a difference when the second clock expired exactly at the business deadline.

In the [scale example](../04-bench/automatic/scales.gamma) an execution starts both requests at six milliseconds, accepts the first reading at seven, and commits a timeout at eleven. A timeout at ten or twelve is rejected in this replay. A host test changes a timeout at the handoff alone. The SQLite row still matches the decision, but the adapter check now rejects the execution.

The [finite experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/source-clock-matrix.mjs) changes two kinds of reply, three intervals, three comparisons and five first-answer thresholds. A separate loop lists every permitted common dispatch and first-answer time up to the tie. In fifty of ninety pairs a schedule can separate the versions. All fifty replays had a schedule on that list and the expected different result. None of the other forty produced a difference. A failed search in the general command still leaves the question open.
