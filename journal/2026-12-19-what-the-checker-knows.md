# Why did an unused line change CI?

19 December 2026

Miguel asked whether we were building a general algorithm or accumulating one search per bug. A [worker emptying a kiln](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-an-unused-line-change-the-answer) gave us an uncomfortable answer.

The launch validator admits exactly one batch number. Our interval proof found it on all twenty programs. In the same builds the schedule search could still try zero launches. An unused comparison suggested the right input to the sampler. Six real failures on day 31 had passed the ordinary bounded progress check, with open calculations. Adding one line changed the result without changing the TLA+ model.

There is a separate mathematical result worth keeping. When collecting a batch leaves the divisor unchanged at zero, the exit check can show that no successful decision ever finishes. The control graph alone loses the divisor. Confirming one late failure alone leaves open whether another decision could succeed.

We stopped work on additional replay patterns. The next test of the [verification design](../03-designs/verification-evidence.md) is smaller. Can one rule for validated integers improve the facts known at later program points across unrelated machines? Check equivalent predicates, initialization, arbitrary self transitions, and mutations that really do allow zero. Count proofs, executions and unknowns separately.
