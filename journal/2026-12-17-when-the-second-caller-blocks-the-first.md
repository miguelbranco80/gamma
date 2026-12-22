# Why did both callers lose their answer?

17 December 2026

The [startup comparison](2026-12-17-who-supplied-the-writers-arguments.md) found two assignments with the same saved state. Does that matter? The Writer could still learn what to do from a later input. The local queue already supplies a stronger requirement. A successful Writer decision must finish exactly when no caller remains.

I ran single-file reviews on both original Writers and on the same one-line change in each. Each edit saves None instead of the assigned tail. A single customer still gets an answer. On the two-caller path the first valid confirmation proposes to finish. The attempted reply would leave the second customer waiting. SQLite rejects the whole transaction. The first answer rolls back too. Both orders reproduce it. The inverse mistake, trying to continue after the last answer, can also fail.

The [new search](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-the-writer-answer-the-last-caller) gets its inputs from real callers, scripts remote answers and checks all rows around the proposed decision. The [eleven tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/writer-completion.test.mjs) include separate stateful recipients. The ledger already held two entries at rollback. The repository already held one new revision. The review exits 1 on the confirmed veto.

This is an automatic finding derived from the queue protocol. Scripted success on three prefixes offers no general progress guarantee. A verifier that rejects the evidence for another reason cannot serve as the same witness.
