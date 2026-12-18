# A counter can skip the bad value

18 December 2026

A machine increments by three until it reaches a limit, then divides by the gap to the limit. From zero it can reach six exactly. At a limit of five the division succeeds because the counter has already reached six. A range covering five and six loses precisely this distinction.

Miguel asked about loop invariants. This one belongs to a loop through machine states. The [compiler tools](../compiler/bin/model/blocked-exit-residues.mjs) can discover it without a user annotation. Take a starting value, ask for a transition that breaks the candidate pattern and use the greatest common divisor of the differences to try a weaker pattern. Examples only suggest a remainder. The final question includes every incoming path and looks for a violation independently in the typed source and in the projected updates. It also asks if a successful exit is possible.

The old check found four of the eight blocked variants in the [timer test](../04-bench/automatic/blocked-exits.test.mjs). The new one found all eight. An idle event can repeat without moving the counter. For a finite history we can look back to the last entry or actual change.

A [separate sweep](../04-bench/automatic/blocked-counter-sweep.mjs) tried 120 programs in 200 SQLite histories. All 60 blocked cases were proved, and the other 60 had real completions and stayed open. A different start, reset or second exit must remain able to overturn the conclusion. This gives no general guarantee about termination or arbitrary functions.
