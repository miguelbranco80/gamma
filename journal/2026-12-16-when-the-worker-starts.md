# When the worker starts

16 December 2026

One of the caption desk changes removed an expiry check. A read has an eight second timeout and the publication window lasts twelve seconds. The first replay started reading immediately and never had a chance to see an ordinary reply at the boundary.

The new [paired search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/source-pair.mjs) tries starting a pending group late enough for the proposed answers. In this case the worker can claim the reads 4,001 milliseconds after the program queues them. At 12,000 milliseconds the same English cue stops one release and leaves the other waiting. In a different edit the queued request's cutoff moved one millisecond. The body stayed identical. The compiler now passes the cutoff and timeout expressions to the comparison alongside the body.

The [scale example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/source-claims.test.mjs) needs both readings. An independent SQLite runner tried the second answer at ten, eleven and twelve milliseconds. Only eleven exposed the change. The altered program queued a diversion that expired before the belt received it. A neighboring test requires the first reading one millisecond earlier. No common dispatch made the proposed difference real.

The solver suggests a schedule. Two separate workers have to run it before review can report a difference.
