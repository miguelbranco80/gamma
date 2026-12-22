# Does the request survive restart?

16 December 2026

If Gamma can prove that each bank request copies the incoming payment ID, can we keep checking that fact after the decision has finished? A stopped worker can leave a perfectly well-typed command on disk. Checking only the newly computed decision would miss an altered ID in that row.

The [recovery audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/outgoing-recovery.mjs) now takes the original input to each crash case and follows equations that hold for every send of an operation. It checks recorded work, the actual arguments supplied to the test adapter, and simulated recipient records when we can identify the source. It skips ambiguous receipts. Both the compiled program and the source certificate must match.

The [experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-request-survive-restart) killed workers 256 times across 22 entry points. Fifteen programs supplied useful equations and 23,636 comparisons agreed, including repeated observations. I tried three changes that the existing recovery tests accepted. Altering the stored amount, changing the ID only on reboot, and changing a simulated recipient record each produced a disagreement.

The important control was changing the payment program itself. It now consistently sends one extra cent. Gamma inferred that new rule and the samples agreed. The previous program can tell us this is a change. Someone still needs to say what fee is allowed.
