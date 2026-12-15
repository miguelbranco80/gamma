# The clock on the way out

I added a real [scheduler](../04-bench/exp1-scheduler/tests/trace-validate.test.ts)
run that retried at the cutoff and a [payout](../04-bench/exp2-payout/tests/verify-tla.test.ts)
run that processed a five-second retry timer after six days. The workers
made the expected decisions. Replaying either trace against the generated
model produced a deadlock.

Both decisions had discarded the payload containing the cutoff. The
observer only marked `pastSafeUntil` on the resulting payload. Neither
a timer's name nor its scheduled firing time can tell us when a returning
worker actually made the decision.

The [store](../runtime/src/sqlite-store.ts) now records the decision clock
without taking another reading. The trace sits in the transaction until
commit. A [callback test](../runtime/tests/transaction.test.ts) records
two different decision times even though notification happens later. In
these two applications the [trace reader](../04-bench/tlc.ts) compares
that timestamp with the previous frame's known cutoff. Both executions now
replay. Changing only the recorded decision time to one millisecond before
the cutoff makes both fail again.

This validates a particular crossing. It does not check that an expression
calculating the deadline chose the right duration. That needs an independent
expectation about time.
