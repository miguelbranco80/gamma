# A receipt from the wrong wait

18 December 2026

A transfer has an approval and a receipt. Both are strings. We made a compiler that used the first saved string as the result of a recovery wait. We kept the user program untouched. It still read `Found(r) => resume r`.

On the direct path the answer was right. After losing the write, timing out the first lookup and reopening SQLite twice, the [test](../04-bench/automatic/task-assignments.test.mjs) received `receipt-B` but returned `approval-A` twice. All 28 active assignment checks had passed. The parcel starter returned the item instead of the label and passed all 21 checks. Both sides started from an already mistaken machine.

[The new check](../compiler/src/task/check.rs) runs while we still have both the waits and the machine. It compares each command, saved slot, restored name, reply binding and continuation against the original task. The faulty compiler stops on line 28 of the transfer. The deliberately edited user program still compiles. Correct translation cannot choose between two legal business decisions.

Seven tracked programs and five historical versions produced byte-identical TypeScript and scalar plans. The comparison assumes the current representation of a suspended task. A compiler that shortens the saved frame will need a new argument for which values can be dropped.
