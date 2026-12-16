# An unchanged payment can recover differently

16 December 2026

I changed one thing about [payout](../04-bench/exp2-payout/payout.gamma) for a trial third release. Its migration replaced the key in a saved `Paying` record. `gamma compat` accepted the declarations and `gamma refine` proved the two programs made equal decisions from a fresh start. Both results were accurate.

[The experiment](../04-bench/automatic/upgrade.test.mjs) started version two. Two checks passed and a generated approval entered `Paying`. We closed SQLite, copied the file and opened one copy with version three. Both copies showed the customer a pending payment. Their outstanding requests were identical.

Then the bank timed out. With all owner rules removed, the old program queued a lookup for `payout:req-1`. Its replacement queued a lookup for `bad`. With guards present, `lookup_target` rejected the new lookup. Rebuilding both programs with the ordinary runtime reproduced each result.

[The sampler](../compiler/bin/model/upgrade.mjs) can generate this history from the programs alone. Failed equality comparisons suggest new input values, including the approval string in this example. It compares the public views offered by the previous release and follows actual runner steps after the restart. A shallow sample can still miss a migration that matters only after recovery of a claimed request. One control shows the miss before allowing that checkpoint.
