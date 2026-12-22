# Two tickets, one interruption

16 December 2026

The question for a shared Writer is which ticket it resumes. We used to interrupt one caller per generated batch. The [new comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-caller-got-the-second-answer) chooses two distinct waits and records the actual Writer commands. Both callers can have attempt number one.

For each read we kill the process before and during the nested completion transaction, then separately just after commit. Before restarting, we inspect the file read-only. A recovery hook must have no chance to disguise an inconsistent commit. Each interrupted read needs a new generation. The two ticket states and both answers have to agree with an uninterrupted run. Old deliveries must leave the stored rows unchanged.

Ten runs across five program entry points with and without contracts gave 60 process interruptions. A stripped Writer that asked about the first payment again while serving the second produced the right final answers after a later retry. Its intermediate command failed attribution. A different edit omitted the second payment from the write and still got a simulated receipt. Gamma reports which caller had no corresponding write. The shipped queue rule blocks that edit.

This is a narrow schedule with one owner. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/batch-recovery.test.mjs) distinguish what SQLite committed, who the Writer asked about, and what the simulated service claimed. Conflating these would give a misleading result even with two correct final answers.
