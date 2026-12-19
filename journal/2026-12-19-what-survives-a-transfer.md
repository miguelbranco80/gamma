# What survives a transfer?

19 December 2026

Take a balance of at most 37 units. A step moves one free unit into a holding account. Another step closes both accounts and returns the sum. Knowing each account has at most 37 units still permits a sum of 74. Adding more bounds on individual fields was the wrong direction.

The [new search](../compiler/bin/core/horn.mjs) gave us a relationship equivalent to `free + held <= initial`. We did not write it in Gamma. Z3 was asked for a set of states containing all entries, closed under the steps and excluding the bad prefixes. A satisfying interpretation gives us a guess. [Checking that guess](../compiler/bin/core/strengthen.mjs) on the original graph caught two deliberately false predicates, one at entry and the other during transfer. [Changing the code](../04-bench/automatic/core-horn.test.mjs) to double an increment made a real close fail. SQLite retained the previous state.

I compared the [sweep](../04-bench/automatic/core-sweep.mjs) at `78c72833` with this version. All 1,934 question identities matched across 72 programs. Exactly 23 changed from possible to proved. Twenty-two were calculations. The other was an issue-time deadline at the [wildlife crossing](../04-bench/wildlife/crossing.gamma). The same relation search handled both.

Of 1,205 calculation sites, 1,128 are proved, four excluded, 70 conditional and three possible. The unresolved ones increment a scheduler retry counter. The solver returned unknown. A finite execution with no overflow would tell us little there. These counts concern this decision projection. Keep the validation, recovery and service checks separate.
