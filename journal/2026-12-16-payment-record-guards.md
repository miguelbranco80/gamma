# Check the whole payment when a rule changes

16 December 2026

Three questions about Payout had survived an earlier check of commands issued before a release. The old build always constructed one payment. The new rules checked the whole record. The admission comparison could handle individual amounts but did not know how to compare them as a group.

[Reusing the checked expression evaluator](../compiler/src/refine/scalar/guards.rs) lets the proof retain every field and the conditions under which the helper completes. It needs a value accepted on both sides. It cannot discard the work of constructing an unused argument or assume a missing component would have agreed.

All three restrictions admit the intact requests the old code can actually build. To check that we had not just made every new rule look harmless, the [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/records.test.mjs) changes the calculation for a single gross amount. The previous code issued a payment of 73,125 with fee 731 and net 72,394. The changed release rejected the saved command. Other controls change a deeply nested value and check what happens when a computation fails.

With the owner rules restored on 22 programs, 19 of the 28 restrictions now have proofs for issued requests, three have concrete reply differences and six rely on the local queue. The program, payment record and rule syntax stayed the same.
