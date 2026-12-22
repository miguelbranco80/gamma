# A different way to fail

16 December 2026

A machine can enter Impossible only when a number is below five and above seven. TLC took that branch. The existing execution check failed to reproduce it. That left the reader with a failed model and an unsuccessful search.

The [source check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-running-program-violate-the-invariant) now asks which results would make the rule false. For the private invariant that excludes Impossible, fresh runs cannot reach any violating result. Change the rule to say the public answer must always be pending and the same TLC step fails. This time an ordinary Finish event produces the forbidden public answer on another path. SQLite confirms it. A third program has an impossible shortcut but a perfectly reachable ending.

This is why the proof and the execution have separate fields. I kept the original model failure blocking even when the proof rules out every violating result. That discrepancy still matters to someone relying on the generated TLA+ model. A disagreement between the proof and committed storage gets a separate diagnostic.

I tried the [sixteen possible Boolean decisions](../04-bench/automatic/witness-results.test.mjs) on all four inputs each. Thirty of the 32 possible result labels occurred. One invariant failed in the model on the two missing results. The source check excluded both. Moving one clause to a reachable result produced a committed counterexample. Cases that depend on earlier history can remain open even if we know the answer's tag.
