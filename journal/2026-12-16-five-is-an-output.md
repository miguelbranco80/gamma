# Five is an output

16 December 2026

The payout policy asks for an example with five payments and forbids a sixth. What would we learn if the author never thought to write that? I removed the contract and every adjacent claim. The [automatic analysis](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-many-times-can-this-happen) reported a maximum of five `Bank.bank_payout` commands, five lookups, one budget check and no finite limit on budget cancellation. The algorithm never reads the variable name `attempts`.

Changing the guard to six gave six. Replacing the increment with a reset to one produced a loop. A new request that replaces a pending one still counts, even if two consecutive snapshots agree about which operation is pending. The compiler emits the actions that incurred cost, the path and an upper limit from each snapshot when there is one. The local condition is simple. Sending one must reduce the remaining allowance by at least one.

That gives an exact answer for arbitrary finite walks in the exported graph. Open data guards still permit infeasible paths. The graph is per instance, with a bounded deferred queue. It does not count bank commits. Whether five is a reasonable choice remains open, but changing five into infinity now leaves a concrete trail a colleague can read.
