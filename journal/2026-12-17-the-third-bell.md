# Only the third bell should ring

17 December 2026

A correction in the [radio poll](../04-bench/exp11-encore/README.md#why-did-the-receipt-replay-stop)
rearmed the bell. Both the ordinary and recovery reviews described
the changed deadline. They also said the input at the generated
decision disagreed with the replay. This second problem was ours.

The model counted from one among the alarms still active. The runner
used SQLite's durable ID. The first row remained in the database as
cancelled. Both representations described the same alarm. Checking
only name and deadline would have let a different error through.
Reenter a waiting state twice at the same instant and all three
generations can have identical names and deadlines.

The [new comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/timer-history.mjs)
reconstructs those generations from decisions. It checks every
stored row at each commit and compares the expected input with what
the generated function saw. This includes entries where the state
tag stays unchanged. Ordinary replies share the same check of
durable timer rows.

Both reviews of the original correction now used row two on both
receipt paths. A [separate print job](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-contrast.test.mjs)
reached row three, rejected row two and caught a mutated cancelled
row. Changing entry to stay preserved row one. The program that
extends the poll still extends it. There is no runtime change.
