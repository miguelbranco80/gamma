# Every way out

18 December 2026

Replaying a failure proves it can happen. I wanted to know if a different delivery or launch value could get the program out. The counter in [this experiment](../04-bench/automatic/blocked-exits.test.mjs) divides by the distance to a threshold after it reaches the threshold. If it can overshoot, there may be a perfectly good exit.

For each way out, [the solver](../compiler/bin/model/blocked-exit-query.mjs) gets every way into the state, including self-transitions. At a threshold of one million it sees zero on launch or an increment of one from a number below one million. Reaching the closing branch then forces the divisor to be zero. This needs a relation between two decisions. It needs no unrolling to a million.

The proof checks the source computation and the projected decision separately. An actual launch commits in SQLite. The generated step with a solver-selected saved value checks a local prediction. It is hypothetical. At 500 the independent store also ran every tick, failed on the last one and kept its timer. A repaired calculation reached the terminal state.

Adding an escape or a jump prevented the claim. On twelve counter variations eight really got stuck and four finished. Only four of the eight had proofs. When a step adds two, a possible predecessor can still be the wrong parity. That missing fact deserves a separate experiment.
