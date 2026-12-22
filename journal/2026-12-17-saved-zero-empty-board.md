# Where did the zero go?

17 December 2026

The database gave us the same answer twice. After the paint was released, the chip and its worst reading were still there. Closing and reopening the file made no difference. The public board in [one edit](../04-bench/tint/edits.json) said the reading was absent.

A search for copied fields alone cannot tell us what happened. No copy might mean a constant, a calculation or an empty answer. [Review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-saved-zero-disappear) now checks each explicit constructor against the view and follows saved values through the arm that returned them. One line shows which states have the measurement, including whether release keeps it. This needs no rule about what a paint counter ought to display.

We crossed six expressions in three states and checked 2,592 individual answers from the generated views. The direct check covers 64 of the 216 mappings. Of the rest, 151 stay open and one has no recognized arm at all. These are useful targets for the next check.

The same experiment includes a host that drops a perfectly good zero. Gamma returns `Some(0)` there. Someone verifying the board as seen by a customer still needs to follow that value out of Gamma.
