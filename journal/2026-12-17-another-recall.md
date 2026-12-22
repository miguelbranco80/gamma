# Does the second example still change the decision?

17 December 2026

The [first field recall reading](2026-12-17-notice-zero.md) exposed two problems with perfectly reproducible differences. One stopped at a number the shop never uses. Another showed `deferred` disappearing, which could mean either handling the event immediately or discarding it.

The [two-file review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-happened-to-the-second-notice) now keeps the first history and, when the comparison has budget, tries one more input. After a zero creates an additional request it can try one, supply a reply and repeat one. When two equal arrivals differ in handling it can change just the last number. In each case it reruns the trace against fresh generated programs. The first verdict stands if this trial fails.

With the changed comparison the shop has a second dispatch pending for notice 1. With a dropped notice while searching, both copies of notice 100 were ambiguous evidence. The new example has 100 followed by 101. The shop ignores 101. The [independent SQLite test](../04-bench/automatic/paired-brief.test.mjs) continues through a crew reply and confirms that only the older version queues the second order. A handler that runs and stays in place gets a different explanation from an ignore.

These are fresh decisions with simulated replies. The comparison never saw the shop's rules. Even a good second example needs someone to decide whether this is a customer mistake or a change in policy.
