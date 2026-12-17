# Did we assume late queues away?

17 December 2026

Trying the [clock checker](../04-bench/automatic/bounds/README.md#can-a-later-queue-still-be-dispatched) on the ticket desk forced a distinction. The existing argument counts every retry. To use it directly we would need each handler to check the date before queueing. The ticket program intentionally queues after expiry.

Instead, mark a queued attempt if it passes the standard runner's deadline check. Its dispatch time must be at least its own queue time and strictly before the original cutoff. In the [Lean relation](../04-bench/automatic/bounds/Elapsed.lean.in), every other entry is still allowed, including sending a late command. The marking attaches to the attempt, so two handoffs can be observed in either order.

The evidence reader rebuilds a separate date check for each measure. Both checks require the original cutoff to survive every route. Only one demands that the source refuse late queues. Lean checked three handoffs on the ticket desk. It also checked four queues and three handoffs on the shelf that permits retrying at equality. The generated results had no axioms.

Changing three to two failed. Trying to claim the ticket desk only queues three failed the Z3 check. I also changed two premises in disposable Lean files. Permitting a tie at dispatch or reversing the order between queue and dispatch clocks broke the proof. We still have to justify those premises in a host.
