# Could any caller get through this branch?

17 December 2026

The [rail example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-refusal.test.mjs) exposed an avoidable gap. A caller sends a positive lane number to a sign whose guard requires a negative one. The previous report could point at one failed transaction. The user would still have to notice that *every possible request on that branch* was doomed.

We can settle this from the program alone. The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-admission.mjs) first confirms a refused transaction and rollback with an independent build. Separately, the solver gets the checked source partition, including the original exit number, the request fields and all the applicable executable guards. It must find a possible branch and a typed request. Only when it cannot find an accepted request do we report the conflict. The sampled number and the history that reached the branch play no part in that last question.

One-file `gamma review` now returns `REVIEW` and exits 1 for that combination. I chose review because a programmer may want this rollback. No business policy or annotation was added. We name the guard that failed on the trial separately from the conclusion about the conjunction.

Negating the argument fixes the example. Allowing even one rare positive number blocks the conclusion. Removing the field binding from the archived solver question lets the guard choose an independent negative number. Two sends written on the same line to the same operation get different proofs. [Scope and replay instructions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-caller-did-the-guard-refuse) cover the exclusions, including joined strings and deferred work.
