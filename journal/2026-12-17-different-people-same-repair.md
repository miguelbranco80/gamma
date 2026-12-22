# You can always revise this estimate. Can anyone approve it?

17 December 2026

The bike shop can reach both its terminal states. Both waiting states have an exit. The shop might even demonstrate a successful repair while every job opened on behalf of a customer is stuck forever.

We changed [repairs](../04-bench/exp6-first-use/repairs/main.gamma) so a decision requires the caller to be both the customer and whoever opened the job. A review finds an actual quote and revision on SQLite. The two roles differ. The [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/caller-cycles.mjs) covers every future caller and arbitrary saved fields once idle in that pair of states. Another execution leaves when the two people coincide.

We ran [108 jobs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-cycles.test.mjs) across three customers, three filers, three possible respondents, approval and refusal, with two versions of the check. Six of the nine customer and filer pairs were stuck. Allowing either person to decide left zero stuck pairs. That change is an experimental control. A shop might want only the customer to decide.

A three-state editing loop also closes. An escape on the sixth revision, a hidden send, timers and deferred inputs prevent that conclusion. The current search needs a short actual cycle and a distinction in the starting data. We did not add an annotation or assume every order gets as far as the cycle.
