# The wrong proposal code

18 December 2026

The reference [telescope scheduler](../04-bench/automatic/night-plan/README.md)
checked the proposal code. One edit dropped the test from both
handlers. Looking for disagreement between immediate and recovered
answers cannot catch that. A review against the previous release
found a changed decision. It did not explain the field responsible.

We now use a changed entry condition to suggest **one edit** to
the last reply. In the old and new programs, replay the difference,
then try that edit in two new stores. The calls, clocks and earlier
answers must agree. With a different proposal code, the old program
sent the reader to the desk. After changing just the returned code
to match the original submission, both versions scheduled the slot.

There was a timing trap. One comparison delivered a timeout immediately.
On replay we waited for the configured five seconds. The original
difference still held. The report now labels that adjustment.
A [guard on the duration](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/night-plan/paired-answer.test.mjs)
can block the second receipt altogether.

In [Reserve](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/paired-reversal.test.mjs) both versions
reached the same terminal. Changing the returned owner to match the
submitted key exchanged the full answers. We checked that independently
against free and occupied rooms. A change to just the label with
other data left different fails the comparison.
