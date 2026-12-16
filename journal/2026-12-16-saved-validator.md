# The validator kept its name

16 December 2026

We changed a helper behind `type Score = Int where accepted(self)`. The declaration, event names and reply types stayed the same. Previously the helper excluded values whose quotient on division by three was 24,374. The new helper excluded 24,375. A fresh comparison and 54 continuations from 12 saved checkpoints found no example. The [independent test](../04-bench/automatic/validator-upgrade.test.mjs) put 73,125 through both releases.

For one ticket we accepted the grade before migration and left it in the deferred queue. Validation during the upgrade rolled back. For another we started a read, migrated successfully, then delivered that grade in the reply. The new code rejected it. The attempt was still dispatched. This is a change in what the suspended program will accept, even if both releases handle every named event.

[Compatibility checking](../compiler/src/compat/validators.rs) now follows calls reachable from retained type checks, including imported helpers and validations of their arguments and return types. Changing such a dependency leaves compatibility unverified. An unrelated helper edit still passes.

The limit is visible with a control that only reverses a comparison and swaps its operands. That rewrite gets the same warning. Proving acceptance of old values calls for a different check from detecting a changed dependency.
