# Two blank lines blocked a proof

16 December 2026

The [upgrade experiment](2026-12-16-fresh-and-stored-payments.md) needed to establish that a new release had changed only the migration. Removing two blank lines at the top of the payment program unexpectedly made the fresh-start comparison inconclusive. I reproduced it by adding two blank lines to the original file with no edit to a single decision.

Our comparison already ignores diagnostic locations on handlers. The generated JavaScript still used line numbers to name private variables for `match` and `if let`. A plain comparison then found different code. Equal text is a useful sufficient test only if we control the irrelevant variation introduced by our own compiler.

I assigned [stable positions](../compiler/src/refine/positions.rs) to these temporaries by walking the checked decisions in the proof copy. The ordinary program and its saved source information stay as they were. This happens before generating the comparison code. A text replacement over generated code could also change a string that the program actually sends.

The [test](../scripts/refine.test.mjs) now proves the moved program without scalar obligations. The ordinary builds have different digests. Changing a log value from `"_m288"` to `"_m289"` still blocks the proof, even though both names look like private temporaries.
