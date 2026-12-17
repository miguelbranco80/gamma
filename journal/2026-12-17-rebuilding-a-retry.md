# Can we rebuild a saved cut?

17 December 2026

On a missing cue [the radio desk](../04-bench/aircheck/desk.gamma) sends
the saved cut again. One edit rebuilds it from the original inputs.
Another uses the original cue on a repeated lookup. Looking at the send
alone leaves the stored value and launch arguments unrelated.

[The comparison](../compiler/src/refine/carried.rs) now follows every
incoming assignment back through aliases and cycles. Only one constructor
based on immutable parameters can account for the value. The first
version of the experiment mistakenly allowed an alias in the initial
block to become a parameter. A later local with the same spelling
exposed the error. The accepted expressions now use the actual parameter
names, and ambiguous bindings block this proof.

I reran the 18 frozen comparisons. Two more edits are proved equivalent,
six of seven matching histories overall. All eleven changes still surfaced.
The [price experiment](../scripts/refine-normalization.test.mjs) exercised
135 comparisons and 720 SQLite histories. Only six comparisons were
proved. Each of the remaining 129 had a different request in at least one
history. Three trips around a cycle did not justify overlooking a later
update.

This is a fresh-start argument. A migrated order with a previous price
of 99 differed from a newly calculated 6. Also, two equal Gamma records
need not be the same JavaScript object. Using the same saved object twice
and constructing two copies can be distinguished by JS reference identity.
The SQLite claims agree by value.
