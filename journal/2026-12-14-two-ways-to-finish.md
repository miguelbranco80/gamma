# Two ways to finish

I wanted to say exactly whose cooperation the worker needs. Four applications shared seven groups of weak fairness assumptions. Removing each group in isolation gave a misleading result for Deadline. It could still finish without the application's clock advancing. It could also finish without a reply or a local timeout. Taking both away left a live call waiting forever.

[The experiment](../04-bench/exp7-pi/driver/model/README.md#whose-cooperation-is-needed) kept all actions available and changed which continuously enabled actions had to run eventually. After four common requirements, Deadline has two routes. Its timer can expire. Alternatively, leases can expire and live calls can return or time out. A lost call needs its lease because a reply is possible only for live work.

Payout and Parallel needed both lease and reply progress. Proposal needed all seven groups from its post-approval phases. No assumption supplied an approval.

Both TLC builds agreed on the 36 additional runs. They classify all 128 subsets per program, since strengthening fairness restricts the allowed traces. I removed the run witnessing one of the joint omissions from a temporary copy of the evidence. [The audit](../scripts/worker-evidence.mjs) rejected the archive even though every individual omission was still present.

A list of assumptions in a configuration records what we chose. A counterexample after withdrawing a promise explains the reason to demand it. I would show the latter to anyone operating the worker.
