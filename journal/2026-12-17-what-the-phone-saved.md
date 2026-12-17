# Can a lost reply hide a wrong save?

17 December 2026

Yes. The [phone adapter](../04-bench/litter/adapters.mjs) can save one
extra team even when every local decision, queue, adapter argument and
reply matches. Checking only a successful return also misses a committed
write followed by an exception.

We used the route and desk answer from `gamma recover`, replaced its
simulated providers with the benchmark adapters, and observed the phone
database on a fresh connection after the run. The [organiser's rule](../04-bench/litter/README.md#does-the-phone-save-the-queued-count)
is one correspondence. If a row is saved, its team count copies the
queued team count. Both programs queued 50. One saved 51, including on
a timeout after the write and a lost reply followed by recovery.

Across 1,200 pairs the recipient showed a difference in 720. In the
other 480 there was no visible row. In the [independent replay](../04-bench/litter/phone-replay.mjs)
all 246 mismatches belonged to the one adapter edit. The check declined
to match two calls to two rows in the restart edit.

This separates three questions. The machine calculates an amount. The
adapter may save a different amount. The application may require a save
even if none is visible. Exact copying answers only the middle question,
and only with reliable attribution. Inferring the other two from it would
be wrong.
