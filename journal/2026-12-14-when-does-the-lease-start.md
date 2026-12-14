# When does the lease start?

My first wall-clock test failed. A bank lookup started less than 25 milliseconds after the payment adapter began, despite a 25 millisecond lease. The test had silently changed the meaning of the lease. The store samples time to claim a row before invoking the adapter. The code between those two events can cross a millisecond boundary.

I kept the original measurement and added a read-only SQLite connection. At adapter entry it reads the actual deadline saved by the writer. [The trial](../04-bench/exp7-pi/driver/README.md#one-store-with-a-wall-clock) then records both intervals at lookup. In ten rounds each with two Node versions I saw a shortest interval of 24 ms since entering the adapter. None of the 480 lookups began before the stored deadline.

The same runs also tested several kinds of unfinished work together. Three clients shared one store. Replies to half of the 48 payments in each round stayed open past their leases. All of the failed calls were reconciled while the others were still open. A separate timer expired and a parallel job completed before I released the slow replies.

I would keep this as a local experiment. Controlled clocks give a repeatable boundary check in CI. Wall time helped catch my mistake about what to measure.
