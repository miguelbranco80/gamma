# What happened to the other attempt?

17 December 2026

The [map example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-pending.test.mjs) issues the same operation twice. If the first reply re-enters the loading state, it retires the other attempt. A second reply cannot arrive on that old attempt and complete the pair. Replace the entry with a stay and it can. Switching the delivery order in SQLite reproduced both cases.

The verifier can now derive that a live request implies a particular saved flag, even when that flag must be false. It first allows siblings. Where consumption of the last attempt matters, a second argument has to establish uniqueness on that operation or lane. We used this to exclude three impossible exits across two catalog examples. Restoring a cancelled sibling in the database failed the check.

A [second missing fact](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-clock-advance-while-the-inbox-drains) was about time. A gate assigned a code and a seven-second deadline. How could a punch waiting for the code have expired before the transaction returned? It couldn't. The clock is shared by every decision inside the scan. We verified the shared values up to the first entry, including any number of intervening stays. Dropping just the clock equality gave a solver counterexample. A real punch seven seconds later could still expire.

On the three historical programs that prompted this work, the two arguments raised 32 answered fields to 36 out of 36. No new source annotations were needed. The results concern fresh instances, subject to the runtime's retirement and replay semantics.
