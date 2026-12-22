# A calculation notice hid a ledger discrepancy

18 December 2026

A [ledger regression](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-local-reads.test.mjs) failed on GitHub at `81bc9c29`. The local proof still showed that the two visible fields came from the same bank posting. Changing just the ledger entry in SQLite changed the caller's stored result but every public view stayed the same. The short report had stopped showing either line.

I reproduced this locally with the altered payment task. The report now has an additional line about missing calculation checks. That was enough to crowd out the pair. The [brief](../compiler/bin/model/brief.mjs) now reserves room for the observed discrepancy and the field equation together. If a nearby reply table will fit, it stays whole. The original assertion passed unchanged. An added control supplies an incomplete check even if future proofs succeed on all five rules. It requires both findings within the eleven-line limit. Removing the evidence must still withdraw the conclusion. The 45 focused tests passed.

The missing calculation notice had a real cause too. Payment has three rules on remote requests and two on the local ledger call. The list for comparing remote protocols cannot cover all five. That is a separate coverage gap, worth addressing without changing the meaning of the remote comparison.
