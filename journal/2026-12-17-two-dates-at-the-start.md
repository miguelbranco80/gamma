# Do the clock in the state and the alarm agree?

17 December 2026

The desk can receive the second report at the exact deadline while its timer is still in the queue. Knowing what happens on each route already helped. We still had to trust that the saved cutoff and the alarm meant the same date.

[Opening the desk](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#when-does-the-wait-end) now yields two independently checked offsets. Moving the alarm to 86 seconds leaves the cutoff at 90. Changing only the stored date to 93 leaves the alarm at 90. Starting SQLite at a nonzero clock makes an absolute timestamp easy to distinguish from a delay. A changed host alarm row invalidates the result.

The clock also exposed a question about the two runs. They have different field paths. Can they accept different elapsed times? Check both domains against the shared declared limits and challenge the actual argument and event validators. Narrowing the upper limit by one millisecond excluded 600,000 on both. In an unrelated auction an excluded interior integer stayed excluded.

Of 50 programs through `7c2652e` one had the required opening, clock and numeric records. Two nearby cases stopped at conditional fields or missing numbers. All 20 race edits had checked openings. The seven opening, handler, start, range, clock, read and calculation suites passed 54 tests locally. These results concern validation and committed starts. The last possible machine clock still accepts valid inputs and then fails to add 90 seconds.
