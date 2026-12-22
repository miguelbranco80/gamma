# A zero inside a grade

16 December 2026

Changing a score validator can exclude zero. Where could that zero have been? A stored set of earlier marks. The `Some` inside an `Ok` in a queued grade. A service response with a map whose values are lists. None of those channels accepts a bare integer.

The [input builder](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/validator-inputs.mjs) walks the actual wire type, selects each constructor on the way and fills the other fields with shared examples. The old executable still has to create a job, accept the input or issue the request. The candidate must fail at the intended step. An old deferred item takes one more control. Reopening without that item must work.

We [reproduced](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/validator-history.test.mjs) 24 histories across eight shapes, including both positions in a map. The report identifies the affected leaf. The full value stays in the JSON evidence. Empty collections and a zero in the wrong variant gave no such example.

One validator divided by zero on another generated value. A blanket exception handler would have hidden a failure elsewhere. Only this search can set that suggestion aside. It records the arithmetic issue and continues trying the other values.
