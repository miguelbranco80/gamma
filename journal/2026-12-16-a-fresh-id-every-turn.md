# A fresh ID every turn

16 December 2026

The convincing part of the polling example was also the easiest thing to hide. An old request cannot keep producing fresh answers after it has settled. The loop must make a new request each time. A proof which simply erased IDs would miss a broken allocator.

We kept a small [Lean model](../04-bench/automatic/Iteration.lean.in) of the extracted transitions. The live configuration is a dictionary entry containing saved values, the command without its transport ID, context and assigned work. Each edge records which answer settled, where the outgoing ID came from and whether there were extra effects. The theorem says that starting with any natural ID, any number of trips around the table restores the same live data, consumes the right sequence of answers under consecutive IDs and advances the pending ID by exactly the number of steps.

[Run it on the Indexer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-repetition-argument-survive-a-separate-proof). The six loops in both builds gave twelve theorems without axioms. Ten direct edits to the extracted table failed in Lean even with the JavaScript checks bypassed.

The trusted boundary still includes how we extracted those transitions and classified clock and ID reads. This proof says nothing about exhausting storage or an actual repository choosing to move forever.
