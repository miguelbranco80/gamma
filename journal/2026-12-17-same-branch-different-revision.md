# Same branch, different revision

17 December 2026

We asked what happens if a rejected scan overwrites the inspected
revision. The offer still held the right quantity. The next scan still
tested the right dock and van. Yet the eventual write could carry a
different revision.

At first Gamma lost the entire answer about the inspection. The
[earlier proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-clock-advance-while-the-inbox-drains)
used an unchanged record to show that no replay could expire the offer.
That was stronger than the clock and the branch choices needed.

Keep that argument where it works. Otherwise identify the fields
copied on every step. Compare a caller on the original record and
the same caller with arbitrary values for the remaining fields.
Check all branches. Use the updated record to check each assignment
and each actual request in SQLite. A timer renewal also needs this
check. Our first attempt still assumed a renewal preserved the
entire record.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-clock-updates.test.mjs)
sent a final matching scan after zero, one, two, eight or 32 mismatches.
With no mismatches it sent revision 12. With any mismatch it sent 17.
Once revision 17 blocked acceptance, the stable choice proof failed.
The messages can change a calculation without changing which branch runs.
