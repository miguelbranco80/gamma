# The sample hid the rule that explained it

17 December 2026

In a sprint application, the second run can win while the command
still sends the first score. A new record comparison showed the
stored attempt and the queued attempt next to each other. On this
example the numbers are two and one. That is good evidence, but we
accidentally let it replace a better report.

The brief had a special case for a complete calculation. It displayed
the input ranges, the last eligible time, the two scores, the tie
breaker and the effect of the alarm. This case only ran when earlier
checks had printed nothing. Showing a record difference first knocked
out the entire explanation. The existing
[renamed sprint test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/calculation-brief.test.mjs)
failed in CI. I reproduced it locally with the same missing line.

Now the [calculation report](../compiler/bin/model/brief.mjs)
keeps those rules and adds one checked example of the mismatch.
For a changed record sample the numbers disappear and the independently
checked explanation stays. The full report retains the other fields.
The focused run passed all 58 tests. This failure was a reminder
that adding a true fact to a short report can reduce what a reader
can learn.
