# Can one private state become two?

16 December 2026

The locker asks for a history after a timeout or a lost reply. Suppose we want to record which happened. We split one waiting state into two. Both show the same message, but displaying the same message once would also be easy for a broken program. A mutation keeps the message while retiring the very call that could finish the pickup.

The [experiment](../04-bench/automatic/view-split/README.md) builds pairs of corresponding states from all aligned branches, starting at initialization. One original state can have two partners. Both proof copies must recheck and produce identical code under this pairing. That keeps terminal data, views, ordered effects, guards, timers and entry behavior in the comparison. A small [independent enumeration](../04-bench/automatic/view-split/machines.test.mjs) tested 864 pairs of machines. Bigger loops can hit the pair limit and stay unresolved.

There is a deployment catch. The [SQLite controls](../04-bench/automatic/view-split/replay.test.mjs) show the new names on the worker interface. A database saved under the original name fails the upgrade. A narrower proof about customers starting fresh is useful evidence for a maintainer. It leaves the normal compatibility and release checks intact. We kept this as a separate experiment while the raw names remain observable.
