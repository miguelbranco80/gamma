# What if the same receipt arrives later?

16 December 2026

A crate transfer has two ways to finish. The driver can receive the original answer or lose it and ask for a receipt. We can ask whether both paths give the **same answer for the same receipt** without asking the author what a crate means. A service sending the right receipt remains a separate question.

An independent [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-conditional-send.test.mjs) broke the draft. Two lookup sites were mutually exclusive. Counting sites as requests removed a possible path from the formula. It said both routes agreed while the actual database stored 9 on one and 10 on the other. The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-equation.mjs) includes every route into the named lookup state in the exclusion query. Missing links leave fields free. Another control always divides by zero. A satisfiable model alone cannot show that the two decisions ever finish. Each published equality now needs an actual pair in SQLite.

I [reran 99 programs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#when-do-the-two-answers-always-agree). Of 66 sampled comparisons, 61 have a conditional equality over full terminal data. The three visible differences in the locker, radio and crate trials stayed open. A task returning a variant and a task assembling a room label needed more than scalar projections. Different clocks, invisible stored fields and the full lookup path all matter in the statement.
