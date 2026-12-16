# Observing a new program

16 December 2026

Adding an owner policy should preserve the ordinary choices of the program. We tried an edit to a disposable compiler that swapped the `Stop` and `Timer` bodies during policy attachment. Both TLC searches completed successfully. Both graphs corresponded to the code handed to their exporter. The [comparison](../compiler/src/verify/coverage/preservation.rs) between them caught the changed destination.

The [original independent calculations](../scripts/policy-graphs.mjs) needed a mapping per application. The CLI now derives it from the two sets of decisions. In the five existing programs both calculations counted 112 ordinary states with 350 transitions and 766 observed states with 1,647 transitions. The 26 fairness groups matched. We kept the original calculations as controls.

The [new examples](../04-bench/policy-preservation.test.mjs) exercise a deferred alarm, a counter, a split answer and one conservative refusal. The ordinary model can choose different branches for two tests on the same Boolean. Tracking that bit in a policy removes an impossible path. Equality of choices is then too strong, so the CLI reports `E0826`. Selecting the bit in the ordinary model first restores agreement.

This costs an extra ordinary TLC search on otherwise successful policy checks. The extra work took roughly a fifth to a quarter of the time of the policy searches on these examples. A mistake common to both projections can still survive.
