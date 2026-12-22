# Which labels can a print job return?

16 December 2026

Three view versions were open after comparing literal arms. One appeared unambiguous to someone reading the [print program](../04-bench/exp6-first-use/print/main.gamma). The helper gives only `Queued` or `Conflict`. The other way to finish is cancellation. None of those labels occurs while waiting.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/view-completion-fresh.mjs) takes the exact copy in the view and follows it back to the assignments. Z3 checks each candidate answer against eight writes to unfinished states and six writes to completed ones. All remaining strings share one additional case. Losing that case would quietly turn a sample of the vocabulary into a guarantee about arbitrary text.

Changing one helper label to `Checking receipt` loses the proof. The [independent controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-completion-fresh.test.mjs) also tried every two-by-two choice of three labels. Of 81 tables, 18 separate the answers. The check agreed with all 324 executions.

This holds for fresh jobs. Importing a well-typed row with any string in it is a different question. The two starters still have possible overlaps on fresh writes.
