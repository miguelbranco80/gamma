# Does a timer matter if our sample never reaches it?

17 December 2026

The replay for a short payout window got a timeout after ten seconds. With a further five seconds of waiting the next payment was already too late. Worker recovery can instead report a lost attempt immediately, so the same program can queue payments at zero, five and ten seconds. A longer search might help in some examples. It would still miss an input it never tries.

I changed the [coverage check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-every-branch-reach-the-proof). It now reads the exact timer and delay attached to each executable commit in Rust. It compares every fresh entry, including re-entry to the same state, against the declared timer and checks that stays never arm one. The count can use an alarm from this comparison when the sample contains no firing. An existing SQLite firing still has to supply matching evidence. A missing trace referenced by a reported example stops the check.

A fifteen-second strict window now yields three queues and a twenty-second inclusive window yields five. Altering the declaration, removing an entry alarm, renaming it or arming one on a stay invalidated the coverage check. All four source projections continued to cover the same 3,223 routes in 189 historical programs.

The executable decision is the shared assumption. A store that arms a different delay can still invalidate the bound.
