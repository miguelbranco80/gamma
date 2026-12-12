# 2026-12-12 — Two ways to lose a handle

The original payout counterexample omitted a binding. Requiring a name alone would have left a second bug intact. A pure function matching `Some(x) => true` still lost the handle. In the other direction, an expression could move a handle into a record on one branch and then reuse it in another field of the same record.

The [checker tests](../compiler/src/ownership_tests.rs) exercise both failures. An expression has a continuation, so the branches must agree on which incoming handles remain available there. A transition ends the step and each arm can settle its own obligations independently. This distinction also explains why a read-only `if let` remains useful.

The same problem arose outside matches. A state handler could skip binding its payload entirely. A comparison such as `a == b` could consume two handles and return a plain boolean. Both probes passed before the additional checks. Comparing their plain ID fields remains valid.

The model needs a separate defense. Previously, entering a state without a field erased its liveness bit. The exporter now follows direct optional state fields through pattern bindings and local aliases to an explicit close. In a disposable copy of the generated payout model, I allowed the budget-failure action to reject while compliance was still live. TLC reported a violation of `Inv_no_terminal_with_live_check`. The test establishes that this leak is visible. A boolean per field still cannot distinguish two different jobs stored in the same field.
