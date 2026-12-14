# Which amount reached the helper?

The [first proof](2026-12-14-unsampled-fee.md) said what `payment` computes for its input. Replacing only `gross` with `gross + 1` at the bank call left the definition and proof byte-for-byte unchanged. We caught it when SQLite queued 20,001 cents for a request for 20,000. The adapter refused that order.

We still had more information in the compiler than in the proof. The [checked decisions](../compiler/src/decision.rs) identify every external or local operation and associate an expression with each declared parameter. There is no need to infer this from emitted text.

The [argument export](../compiler/src/codegen_lean/argument.rs) starts from the original task inputs, follows the chosen parameter into a pure helper and applies the same payment rule there. I checked both releases. Each has two approval edges, one post, two lookup edges and two routes to the ledger. Seven constructions reduce to four proofs per release. The two ledger calls come from a direct bank success and a recovered success.

With the altered call, Lean proved that a 20,000-cent request constructs a 20,001-cent order and violates the rule. The helper proof still passes. The result now distinguishes the faulty caller from the correct helper without running the service.

This covers the construction when it occurs. It cannot ensure that the bank is actually called, or that bytes arrive unchanged. The exporter refuses nonuniform sites and dependencies on earlier replies. Reasoning about the provenance of a permit needs more than immutable input substitution.
