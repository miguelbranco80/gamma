# When should two answers be equal?

16 December 2026

Two [finish-line mistakes](../04-bench/automatic/timing/README.md) left the human review unchanged. The distinct route for the second lane still asked for lane 1. A different edit gave the second lane credit whichever runner won. Comparing against the old release caught both. Could the current program alone supply a useful question?

I first tried equality by itself. In 22 stripped programs, nine projected fields already repeated a terminal value. These included missing receipts on both cancellation and refusal, and a finished flag on two kinds of completed appointment. None established an error. The more useful question concerns what the whole public answer hides.

The [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/matching-examples.mjs) looks for separate arms giving identical complete public views, plus a third distinguishing answer through the same handler. It retains the same starting arguments, event order and times. In this trial SQLite saved First, Second and Tie. The first two cards were identical, including the margin. A public version that still distinguishes the cases suppresses the question.

For requests I required both actual claims to be live together in SQLite and both ordinary replies to be handled. That eliminated the deliberate race where the first answer wins. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/matching-examples.test.mjs) also cover accidental equality on some inputs, a guard that blocks the request, and a stored body changed after dispatch. Each loses the question.

The refreshed 22-program execution pass covered 89,093 decisions. Twelve programs exposed 36 public paths. None met the narrower trigger and none used named lanes, so this pass supplies no positive lane coverage. The controlled cases are essential. To repeat the corpus measurement, run the [bounds corpus](../04-bench/automatic/bounds/README.md) and inspect `matchingExamples` in the archived `executions.json` files.

The owner can still deliberately ask twice or publish the same answer. These examples justify asking. They cannot decide the requirement.
