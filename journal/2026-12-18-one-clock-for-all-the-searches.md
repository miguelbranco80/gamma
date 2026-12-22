# How much time did the first call take?

18 December 2026

The [depot test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-strategy-cases.test.mjs)
changes only the stored timeout after a second possible caller decision.
On a busy host I got an open question instead of the expected disagreement.
Eight repeats caught the changed value. The test exercises real SQLite
writes and the incident initially looked like a replay problem.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/caller-strategy-proof.mjs) was sharing
one five-second deadline across the attempts to find a strategy. On
one clock every turn of the event loop can count against the next state.
Simulating a six-second delay between reads reliably reproduced the
open result even on the original program. It now gives the proved
two-way choice. Both the changed request and a silently dropped callback
still fail the replay.

I kept the byte and time limits on each solver call and bounded the
number of groups of assignments tried. That can still leave questions
open, especially for machines with many clocks. The certificate still
has to pass independently. The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-strategy-audit.mjs)
found a sufficient call in all possible idle states of 22 programs,
with 38 replayed histories and 139 checked solver answers. Two more
programs could need callers and remain open.
