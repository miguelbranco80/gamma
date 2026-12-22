# Whose chip is the meter reading?

17 December 2026

Three changes to [a scan](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-does-a-new-scan-actually-ask-for) still queue a read and enter the same state. One sends the new chip but remembers the old one. Another remembers the new one but asks the meter about the previous chip. A third cuts only the timeout for a corrected batch to one second.

The first short history used the same code twice. It agreed with every proposed copy. We now reuse the solver check for a single caller exit and try changing just the last input in a second SQLite run. All six direct reads in the existing caller tables got a proof and a commit. The search found a second payload for three.

I also predicted the wrong result in the public client test. The script had an independent answer for the new chip. The program happily signed off on it despite asking about the old one. Letting the meter answer the question it actually received made the board say “Try again”. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-reads.test.mjs) now keeps both results.

A passing board test can miss a broken question. Show the two copies beside each other, even if a few example readings make them look identical.
