# What does RunnableNow promise?

17 December 2026

The earlier [cancellation experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#will-waiting-longer-unblock-the-alarm) left a due timer and two checks waiting for delivery. The worker promised it had work to do. Could it ever reach either adapter if we just let the clock run?

I kept the state, context and exact timer fixed, including its due time. I let the clock range from the failed attempt through the largest safe integer and recalculated the requests and guards for each time. The [query](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/blocked-alarm.mjs) has no solution in that example. The [replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/blocked-alarm-run.mjs) reopens the original file. At 30,001 ms it fails again without calling either adapter. An independent worker repeats the experiment at the largest safe integer. It still reports `RunnableNow`.

The tempting shortcut is to label every such refusal a permanent stop. A second [example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/blocked-alarm.test.mjs) admits the request at exactly one millisecond after 91 days. The solver found it and SQLite committed. Moving the passing time before the alarm instead excluded all retries. A third case already had a dispatched sibling. Its reply can retire the timer and recovery can run first. The report leaves that case open.

The distinction matters for the person operating the worker. More retries cannot repair the first checkpoint. Another input or a change of program could. The existing review verdict remains a request to inspect the refusal.
