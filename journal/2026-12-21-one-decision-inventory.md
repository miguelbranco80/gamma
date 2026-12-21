# One decision inventory

Review used to open a program twice to reason about the same local reply. One projection carried the flow of values into saved fields. A second projection carried local replies and the evaluations on each branch. Review counted the reply sites to decide whether the two projections lined up. Equal counts alone say little about the contents.

I removed the second compiler command and the traversal mode that chose between those inventories. The [same lowering](../compiler/src/refine/scalar/induction.rs) now records which checks precede each commit, the arguments of each local reply and the input conditions. The [comparison](../04-bench/automatic/core-domain.test.mjs) reads the ordinary and mandatory verification inputs independently and compares every field on a refined caller and on Writer. A [corrupted local reply](../04-bench/automatic/local-reply-source.test.mjs) still has to disagree with the separate source reader.

This removes a source of divergence. The questions remain different. A calculation can fail before a valid commit exists. The next step is to use that distinction in one shared set of proof rules.
