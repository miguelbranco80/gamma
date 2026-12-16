# Can a caller actually get that error?

16 December 2026

The solver compares the possible inputs to two functions independently. It can suggest that both functions fail, one when a number is zero and the other when it equals two. What if the program always sends the *same* number to both?

The [replay](../compiler/bin/model/order-replay.mjs) uses those values to propose starts and public inputs. Both programs must accept the same start, reach the same rows and produce the same initial views and callbacks. We dispatch the same event. A change requires different public errors and intact databases after the failed transactions. One [control](../04-bench/automatic/refine-first-errors.test.mjs) repeats the event ID to check that failure really left the timer and earlier request available.

The [first 253 pairs](../04-bench/automatic/refine-error-matrix.mjs) yielded 192 changed errors through SQLite. Each matched the errors recorded independently with generated clients at the selected input. Trying 22 harder helpers yielded 153 differences, 57 proofs and 43 open comparisons. The shared argument example stays open, as does one where the caller has to send another event first.

A changed error can coexist with an actual crash on both versions. A review still reports that failure first.
