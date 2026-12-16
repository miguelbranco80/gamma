# Return the decision from a helper

16 December 2026

Naming the condition worked, but extracting the whole choice into `decide(x)` could stop verification with `E0823`. The author had written exactly the same constructors. We needed to follow them across a call.

The [model exporter](../compiler/src/codegen_tla/views/returns.rs) now follows the local function's parameters, bindings and alternatives. One opaque return can still prevent projection of the complete result. The [source check](../compiler/src/refine/scalar/induction/returns.rs) separately reads the constructor bits of a successful helper evaluation. Neither takes a sample answer as evidence.

For all sixteen Boolean functions on two inputs we compared the inline decision, a helper and a nested helper on records. All 192 SQLite decisions agreed. A second experiment covered four fields, immediate and saved, with 512 input cases across the two modes. We compared both implementations on each input. Flipping the saved test changed the expected 128 of 256 results. A survey found 71 identical model and configuration files across 33 existing programs.

The [word regression](../04-bench/automatic/witness-source.test.mjs) now distinguishes a provably impossible request for rejection from a real rejected example with the same helper. Returning a dynamic parameter or calling an imported helper can still stop the check. A failed projection must stay visible.
