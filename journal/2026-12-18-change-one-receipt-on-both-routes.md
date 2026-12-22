# Change one receipt on both routes

18 December 2026

The [second blind trial](../04-bench/automatic/receipt-study/README.md)
missed a check on the design of a pane. I tried a more constrained
question. Start with a receipt that both paths can use. Keep the
batch and sufficient width. Change just the pattern. Do both answers
still mean packed?

The [solver](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-edit.mjs) found the four
inputs together. The [replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-asymmetry.mjs)
observed the write, a stored record, a new claim on lookup and a
different public result. The same happened for tint and thickness.
In another example a vehicle could change **only on the direct
answer** without blocking clearance. An unrelated runtime guard kept
the example. A guard on the missing condition ruled it out.

The first expansion of this search gave a misleading answer on
a new scheduler. Several edits could change an unrelated refusal
when the other path had already refused for a different reason.
We kept cases where the edit breaks a proved requirement for entry
to the previously common terminal. The requirement can involve two
fields, including a choice between two valid approvals.

The [regressions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/asymmetry.test.mjs)
exercise real SQLite histories under two kinds of loss. No inference
about the intended authority of a scanned or reprinted document is
needed. The cost of that discipline is silence when both paths
omit the same check.
