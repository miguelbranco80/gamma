# One zero before and after restart

16 December 2026

I thought the risk in extracting two calls was which validation would run first. The [small matrix](../04-bench/automatic/refine-call-matrix.mjs) uncovered a simpler problem. A caller could pass JavaScript `-0` and distinguish the proved rewrite `n` to `n + 0`. Checking a serialized trace missed it. Checking `Object.is` on the live result caught it. A failed operation could even expose the sign on the public error.

Gamma has integer arithmetic, with one zero. We already imposed that rule on arithmetic results and persisted JSON. I applied the same rule to inputs at the host boundary, including clocks, live replies, migrations, public views and direct generated calls. Copying before normalization costs extra work on structured inputs. It keeps frozen caller data intact and avoids reading a getter twice. Bad numbers still reach validation.

All four original [client probes](../04-bench/automatic/zero-values.test.mjs) failed before the change. All four and the direct decision check now pass. Across 540 input pairs, three differences disappeared. Six genuine changes in which error reached the caller remained visible and unproved. This is a reason to keep an independent test at the actual API even when the solver and stored histories agree. A proof about integers needs an implementation of the same integers.
