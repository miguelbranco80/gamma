# What if the second read arms the timer?

17 December 2026

In a [cold store](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-one-read-start-the-next-before-the-timer) we knew the worker could find a bin and inspect its seal. We had a clock and reply example for the archive write one millisecond before the seal expired. The restart search still missed it. Its schedule expected to claim both reads together. The second did not exist until the first returned.

Now a fresh worker can confirm one read at a time, then run the last batch with other reads still pending or act on a timer the final reply just armed. Before continuing, check the identities and generations of the settled attempts and the live timer. Use the same checkpoint in the process that dies. A changed earlier generation, swapped settlements and an old timer all invalidate the run.

Disabling the new schedule retained the same first 12 process kills. With it enabled the count rose to 17 and redelivery checks went from 11 to 20. One version reissued the archive command after a lost reply. Attempt four produced the second ordinary record for the same lot. The print desk's report stayed unchanged. The four recovery suites passed 21 tests.

Three trials each took a median of about 2.25 and 2.91 seconds locally. The 20-crash budget is unchanged. This path needs immediate replies, a single timer at handoff and an isolated write. Delayed earlier responses and two new writes need separate work.
