# The service always answers and the transfer still waits

16 December 2026

The earlier progress check said work could repeat in the depot. Our attempt to run that path stopped because it expected a service call at every step. The interval with only a timer was the point.

The [new replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/recurrence-timed-store.mjs) launches through the real scan, waits for the move to time out and gets Pending on a receipt lookup. Thirty seconds later the alarm fires and the worker actually hands another lookup to its adapter. The same happens again. At 10, 40 and 70 seconds the machine has the same saved data and work. Request IDs have advanced from four to six. The original expiry timer is still cancelled.

A separate [decision check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/recurrence-timed-law.mjs) establishes repetition of this exact sequence for any finite number of turns within clock and counter limits. It assumes the same immediate answers, timers fired when due and no competing inputs. It does not predict that the service will always say Pending.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/recurrence-timed.test.mjs) also reached a guarded response requiring the number 73, a four-step route and a route starting on an alarm. Three other examples matched for two turns and then diverged because of a clock, a new ID or an expiry. The repeated pictures alone would have been misleading.
