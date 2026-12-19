# Which call is still live?

19 December 2026

A sweep with monotonically sampled clocks stopped on four programs at the one-request check. There were two different reasons.

In [the scheduler](../04-bench/exp1-scheduler/scheduler.gamma), a child can be running or its status can be under investigation. In [Pi's driver](../04-bench/exp7-pi/driver/parallel.gamma) the fast read may be followed by another read while a slow sibling is still running. In both programs an independent bound on each operation lost the fact that some calls replace each other. A [small fixed point](../compiler/bin/core/population.mjs) now computes candidate multisets of outstanding operations by control state. The ordinary induction checker still has to prove the result. An unbounded arrival loop fails the finite profile.

The [checklist](../04-bench/auto-holdout/checklist.gamma) really starts two catalog reads. [Crates](../04-bench/automatic/crates.gamma) starts three dock writes. The scheduler now assigns distinct reusable positions to requests of the same kind. A stay preserves unaffected siblings. A reply retires the particular request in the selected position. We checked both catalog reply orders using original SQLite attempt IDs.

TLC first reported a checklist stall. It had let the second reply take the first-reply branch. The [path checker](../compiler/bin/core/separate.mjs) recovered the missing Boolean and the refined model terminated. Keeping the Boolean false preserved the stall. Crates still permits repeated timeouts. Both the slot counts and the chosen issue matter. Knowing which request SQLite retired still doesn't let a payload-free handler read a field that its language interface omits.
