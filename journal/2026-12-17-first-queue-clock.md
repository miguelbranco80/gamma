# Which clock started the six days?

17 December 2026

[The older experiment](../04-bench/verification-results.md) required a duration supplied by the owner. Could we establish the actual rule before choosing the right duration? The finite model already suggested a fixed delay. The source checker compared individual sends against dates in the same handler. Neither told the short report exactly what survived every retry.

[Remember the first cutoff](../compiler/bin/model/dispatch-windows.mjs) in the proof. Take a candidate offset from one actual queue. Track possible first and later issues and suggest which saved dates still carry that cutoff. Recheck all the suggestions, every transition and every active send, including the other lanes of the same operation. A passing check gives one rule for a fresh instance. In payout the offset is six days. The mutated source proves eight instead.

In [SQLite](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/dispatch-windows.test.mjs) the approval arrived early. Handling the deferred event first queued payment 680 ms later. Dispatch came another 200 ms after that. The saved deadline used the middle time. Reopening and retrying one millisecond before the boundary reached the adapter. At equality the request expired.

A handler can also prove a fixed span supplied as an input when only one value reaches the send. We still cannot derive how long a recipient actually remembers a request from this code.
