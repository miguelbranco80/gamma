# One exit can have three answers

18 December 2026

While checking the new print-counter experiment I ran the [caller audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-rules-audit.mjs) over the tracked programs. It stopped at [Publish](../04-bench/exp13-radio/original.gamma). Z3 agreed with the compiler's file. The independent count of questions was two short.

The handler can stay open or finish a publication. On completion the same exit can produce three different labels. The audit understood choices in an arithmetic calculation, but still counted just one question when a result equation selected a label. The compiler had asked about each of the three, then checked the other branch and looked for any incorrect or missing assignment.

The audit now checks the labels against the expression's literal leaves, rejects duplicates, counts each represented alternative and still checks the solver file, its digest, all answers and the inventory of source exits. A feasible label in the decision alone need not occur in a run.

With the fix, the local run across 60 tracked programs verified 150 caller and timer handlers, 221 exits, 250 examples and 20 FIFO replays. The separate admission question for one guarded single exit remains open. Added the desk, workshop and print counter to ordinary verification so this count gets exercised after each change.
