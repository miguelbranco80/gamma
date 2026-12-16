# The second exposure

16 December 2026

The recovery search used to keep a crash point per state, operation and phase. Two exposures sent by the same handler made that choice look reasonable. Losing the first reply and losing the second looked the same from the state machine.

I tried a [second exposure](../04-bench/automatic/retired-writes.test.mjs) with a different plate. The second camera record can exist when recovery only inspects the first. The replacement worker reaches Finished either way. In both cases the second outbox row says Cancelled. The recovery of the first attempt already moved the machine elsewhere.

The [sampler](../compiler/bin/model/recovery-search.mjs) now spends spare crash points on later positions in a group. It can show both sides of this particular ambiguity. An independent camera stored the plates in a second SQLite file and answered the lookup from that file. The single plate and two plate runs really did finish with the same local statuses.

Gamma can identify a recorded command that never had its answer handled here. Whether a second plate is acceptable depends on the job. The control model still declines this write pattern. A successful replay gives no reason to remove that limit.
