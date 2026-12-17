# The spare kit

17 December 2026

Before opening the [workshop source](../04-bench/exp14-split/workshop.gamma)
I ran the first allocation prototype on the [locked program](2026-12-17-two-amounts-before-reading.md).
It found one terminal caller decision, four candidate interpretations
and a proof of the balanced split with preference for the first part.
The remaining number equalled the target minus both parts. Reading
the program afterwards identified those quantities as window seats,
aisle seats, signups and people waiting.

The [independent enumeration](../04-bench/exp14-split/oracle.mjs) and
two executable paths cover 10,829 input combinations per version.
The test includes all eight programs, twelve rejected inputs, a
restart and a swap in the host.

I then tried the seven edits. One changed who gets an odd seat.
Another forgot to transfer an overflow, so the proposed pair could
violate the aisle limit. Counting only the window table against
signups lost the expected equality. Removing the kit limit gave a
different, internally coherent problem. Changing only the label
preserved the arithmetic.

A more subtle miss was reserving one spare kit. With no kits, the
new capacity stays at zero. The prototype stripped the zero branch,
proposed `kits − 1` and recovered a valid optimization by treating
signups as a cap instead of the target. Its question about the
remaining count was misleading. We need to preserve the conditional
capacity and test which explanation agrees with the discrepancy.
These prototype findings precede integration into review.
