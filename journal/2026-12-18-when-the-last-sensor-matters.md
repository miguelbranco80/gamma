# When the last sensor matters

18 December 2026

Suppose a lock opens with exactly one of three sensors on. Every pair can be off while the remaining sensor opens the lock. Pairwise requirements cannot explain why an entirely dark panel stays locked.

The [source check](../compiler/bin/model/prerequisites.mjs) can now ask about all eight combinations when the terminal reply depends on three ordinary Boolean input fields. This still goes through the induction proof, including every other route to that exit. The short explanation names what changed and which two flags stayed fixed. The longer one can summarize an odd or even count.

In the [full experiment](../04-bench/automatic/receipt-study/README.md#can-two-flags-at-a-time-explain-three), the number of rules with both exits precise rose from 118 to 256. Independently running the generated machines in SQLite gave the expected answers in all 4,096 cases. Every one of 24 changes to a proved parity condition broke its proof.

Combining those conditions mathematically recovered 325,440 of 325,440 possible distinctions across the pairs. We ran the complete matched history comparison on 18 programs, with 552 histories. We did not run all 65,536 pairs end to end.

A different test changed just the lookup adapter. All eight parity results then disagreed with their direct answers. A proof about two paths receiving the same reading says nothing about whether both receive it.
