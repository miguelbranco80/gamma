# One file can launch several solvers

18 December 2026

We saw the effect of a busy machine on a test of the later write and intervening lookup. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/token-writes.test.mjs) asks for a successful analysis before altering the adapter and the durable queue. It stopped at the first assertion. The write comparison had spent its three seconds and returned `unverified`.

The same test passed on its own. The full run alongside it also passed that group. Node saw 14 available cores and the group contained 26 files. Running up to 13 at once is expensive when each file can launch compilers, solvers and database workers, especially alongside another suite.

The previous crash tests already limited file concurrency. The [driver](../scripts/verify.mjs) now applies the same limit to its direct Node test groups. The limit is at most four files, leaving one slot where possible. The [group tests](../scripts/verify-groups.test.mjs) check one to 64 available cores. All five passed. No check was dropped and the solver still has the same deadline.

This limits one invocation. It cannot reserve CPU time or turn a timeout into a successful proof. Check the full command again with a fresh compiler.
