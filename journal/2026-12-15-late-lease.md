# The lease arrived after startup

The [source evaluator](2026-12-15-check-the-question.md) agreed with TLC on a false invariant. The [lease program](../04-bench/resources.test.mjs) starts empty. An event acquires a lease and requests release. After committing that step, both checks said the machine had no live obligation. All eight states passed. Reopening SQLite showed the handle and an outstanding release request. A timeout still left the same handle in the next state.

The scalar bit looked for a linear record literal in a top-level `let` in the initializer. A different path through the code generator took over when any state had an optional handle. Both shortcuts missed genuine obligations. Even a close can coincide with a replacement.

The [new calculation](../compiler/src/codegen_tla/resources.rs) uses the required fields of each checked state. For instance, a product contains a handle when any required field contains one. A choice guarantees presence only when every alternative does. Direct optional slots retain their separate tracking through explicit closes. Unsupported conditional layouts such as a nested option block model export. The [graph audit](../compiler/src/verify/coverage/effects.rs) also checks the required bit and the optional slots.

The same invariant now fails on `Start`. The corrected policy reaches release, and the SQLite run loses the handle only on the authorized reply. Presence still says nothing about the ID of the obligation settled by the service.
