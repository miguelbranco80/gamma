# How many reads are left?

16 December 2026

In the [checklist](../04-bench/auto-holdout/checklist.gamma) both reads have to succeed. The machine cares how many have succeeded. In the [race](../04-bench/automatic/lanes/race.gamma) it cares which one succeeded. Treating both as a lack of reply identity forced unnecessary syntax on the checklist.

The graph now represents several simultaneous reads on one operation with an ordered set of count markers. Remove one for a reply or ignored answer, then replace everything on state entry. The independent DOT reader rejects a gap in the numbering. No marker refers to a particular attempt. Keeping this representation to batches launched on entry also matters for progress. On an infinite execution that keeps one original attempt alive, there can be only finitely many same-route answers before all its siblings are gone.

I changed just the model to drop an initial request or retire the entire batch on a timeout. Both models passed the original terminal invariant. The [decision checks](../compiler/src/verify/coverage/tests.rs) rejected them. The [larger exercise](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/bounds.test.mjs) also checked the three-then-two case in Lean.

The original checklist exposed another problem immediately. After both successful replies, the model could still choose the branch meaning “I have not received one yet”. The saved Boolean needs its own treatment. A count alone does not encode the decision.
