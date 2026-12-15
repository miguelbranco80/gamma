# One state with three public answers

Both versions of the [payment task](../04-bench/exp4-payments/README.md) finish at `Returned`. A single label on this state cannot capture a refusal, a cancellation and a payment. The view comparison initially stopped with `E0823` in both releases.

The [projection](../compiler/src/codegen_tla/views.rs) now keeps one additional enum slot only when a requested view directly matches a terminal result. It survives a collision with an existing field name. The transition check caught a substitution of one returned constructor for another that left the exported invariant green. Both releases passed the same policy in twelve states each. Changing only the legacy status after a receipt failed it.

The [file publisher](../04-bench/exp5-publish/publish.gamma) shows a limitation. A reply can report a successful publication or a conflict. Both answers survived in the model. Negating the accepted flag left the exported TLA+ byte-identical when checking that either answer could follow a decision. The [execution test](../04-bench/observations.test.mjs) caught that reversal immediately. Checking a list of possible answers omits which input produced which answer. This case needs one additional piece of data in the model.
