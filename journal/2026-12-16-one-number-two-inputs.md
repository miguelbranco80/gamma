# One number, two inputs

16 December 2026

We can now prove that the [bill](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-replay.test.mjs) with an unchecked denominator is readable on fresh starts **if** its guard filters the same quantity that reaches the calculation. What happens if a request checks the spare measurement? An early search chose 3 for both inputs. The application rejected it. Changing just the spare would have exposed the bug.

Use the [actual startup rules](../compiler/bin/model/initial-guards.mjs) a second time. First ask whether an admitted launch and a later write can possibly break this read. Give every send separate arguments. Connect decisions only by their immutable context. Require a successful start in SQLite. If there is still a possible failure, use the rules to find a better input and run it. Ordinary probing stays independent.

On [nine programs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-guards.test.mjs) with 450 starts, 309 launches passed. Of those, 57 committed an unreadable answer on the tested continuation. Four versions gained proofs. Four had failures replayed. One refused all starts, so it received no read proof. A separate example uses two string rules. Numbering their constants independently could make unequal labels interchangeable and hide a failure. One vocabulary shared by all rules preserves that distinction.
