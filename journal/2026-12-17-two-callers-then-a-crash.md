# Two callers then a crash

17 December 2026

A process can die during a read while two callers have already
committed inputs. The store has accepted the callers, the adapter
has no durable answer yet and the first worker may still send its
answer late. An ordinary crash just before or just after the caller
transaction misses part of this situation.

Use the [uninterrupted reply examples](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-two-waiting-callers-survive-a-crash)
to choose two different inputs. Kill the worker before committing the read.
From copies of the very same cold database, try the original answer
and a different permitted answer. In both cases present the old
generation's reply again. Compare each run with the uninterrupted
execution for the answer that actually wins.

A terminal response stopped replay and left two callers in the inbox.
It would have been wrong to require an empty inbox. The bike program
otherwise opened an offer or queued a hold. Seek followed by jog
gave a different cursor from jog followed by seek. The [test](../04-bench/automatic/recovery-fifo.test.mjs)
also reversed two inputs that happened to give the same result and
deleted a retired alarm. Both controls failed as intended. Checking
just the public view would have missed both.

The experiment spends spare interruption slots on initial reads
with two callers at the same instant. The comparison ends at the
first retry. Longer queues, delayed arrivals, repeated interruption
and concurrent recovery remain separate questions.
