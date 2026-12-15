# Retrying after expiry

The [timer fix](2026-12-15-the-next-timer.md) broke the scheduler's
existing `Live_running_eventually_progresses` requirement. On the old
program TLC found a cycle through `RetryChild` after crossing the cutoff.
The client could keep replacing its timer. There is an important distinction
between that abstract path and an actual call to the child.

I ran a 60-second retry window with 100 manual requests, one every 20
seconds, holding off the pump. The original SQLite machine cancelled 100
attempts and left a new run pending. As soon as I pumped, the existing
dispatch check expired the command locally. The only remote call was
cancellation. This is evidence of repeated renewal before dispatch. It
does not show an expired request reaching the child or reproduce every
reply in TLC's cycle.

The [scheduler](../04-bench/exp1-scheduler/scheduler.gamma) now treats the
cutoff like the existing negative probe. It starts draining immediately.
The [TypeScript comparison](../04-bench/exp1-scheduler/tests/parity.test.ts)
keeps retries open until one millisecond before the boundary, then exercises
equality and 100 later requests. Exactly one cancellation reaches the
recipient. The two original safety and three progress properties hold in
the revised 216-state search. Removing just the new guard breaks progress
again. Neither the requirement nor the scheduling assumptions needed to be
relaxed.
