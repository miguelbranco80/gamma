# Where a solver beat a full handler checklist

16 December 2026

Can a reviewer learn something stronger than “we tried a lot of inputs”? The [comparison](../scripts/compare.test.mjs) visited every named handler of the introductory payout and still missed an ID change behind `cents * 2 == 24690`. The [new command](../compiler/README.md#checking-equivalent-decisions) found an input of 12,345 and replayed it in generated code. A separate SQLite run confirmed a different payment ID. No owner named the dangerous value.

On the positive side, dividing by ten twice preserves the fee across the admitted input range. The compiler produces the arithmetic question, including overflow and division traps. Z3 must show there is an input, then exclude disagreement or failed evaluation. Private task field renames can pass by checking the normalized program without a solver. We retain the fee query in CI.

A reviewer caught two ways to overstate this result. [Name capture](2026-12-16-two-cents.md) broke the emitted computation. Omitting executable guards could let an inverted approval rule pass. We fixed the compiler first and kept executable rules in the default check. Comparing the old payment task with the guarded release now requires explicitly excluding rules to establish just the common decisions.

We still trust the translator and solver. The proof covers fresh decisions, including views. It says nothing about importing existing databases or whether either version is the right program.
