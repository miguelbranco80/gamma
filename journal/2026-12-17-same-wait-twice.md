# What happens if the driver withdraws during the second test?

17 December 2026

Two programs handle withdrawal. One cancels the second test. [R04](../04-bench/grain/README.md#two-lab-requests) accepts the event and keeps the same test outstanding. Its event handler exists and the instance stays live. Checking either property by itself missed what the driver cares about.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/repeat-entry.mjs) follows a single opening request through a possible second wait. Each possible pair of decisions shares the known saved values. Inputs and clocks can vary independently. An impossible pair drops out. If the remaining graph permits a third request, this analysis withholds the summary. It can also discover that a second reply kind queues another request. That caught R03.

[SQLite runs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/repeat-entry.test.mjs) checked both orders for withdrawal and handoff and verified the actual request number and disposition. R04 retained request two in both orders. Explicitly ignoring the event left that request alone too, but the executable reported the difference. A changed request in the replay failed the comparison.

Across the frozen programs, these were the only two edits that changed this summary. An argument can still change when an operation repeats. A cancellation can leave an effect at the service. The [claim](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-can-happen-on-the-second-wait) stops at the local decision and request queue.
