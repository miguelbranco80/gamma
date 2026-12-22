# What did the whole record check?

16 December 2026

In the [locker](../04-bench/auto-holdout/field/pickup/app.gamma) a helper checks that the confirmed slot is the one we saved and that the slip is nonempty. In source induction the helper used to leave both branches open. A human could read the check more easily than the verifier could.

The compiler already knew how to compare a few total helper predicates across releases. We reused the part that expands equality over the fields of a validated plain record. Induction can now establish agreement on parcel, station, bay and lease before either opening route succeeds. The check keeps the actual parameter validators and all eager expressions. Inequality needs just one difference. Records with unsupported members stay outside this rule. Comparing the represented subset would lose information.

The [stock control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluation-records.test.mjs) divides by a count in a second record after checking a count in the first. With equal records the operation is safe. Comparing just a card and a flag can leave two different counts. Gamma replayed a division by zero in that version. Giving an otherwise unused argument a stricter type still reproduced its validation error. The executable helper stayed exactly as written.
