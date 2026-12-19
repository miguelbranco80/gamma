# A failed decision is an outcome

19 December 2026

A tempting design starts with a relation between committed states. That is excellent for proving many invariants. It loses the answer to a basic question. Could a legal request reach a calculation that prevents any commit?

The [decision design](../03-designs/verification-core/decisions.md) keeps the failed prefix. Division after testing for zero and division in a temporary before the test now produce different obligations. A failed executable rule also has two explanations worth separating. It could have evaluated to false, or the calculation in the rule could itself have failed.

Reading the current backend again changed the size of the proposal. [Decision validation](../compiler/src/decision/validate.rs), [task checks](../compiler/src/task/check.rs) and [expression readback](../compiler/src/codegen_ts/readback.rs) already compare important parts of the translation. We can keep them. The missing contract connects evaluations, implicit checks and resulting actions all the way to the artifact being run.

One detail I would settle before optimizing anything is argument order. Payload fields, timeout and cutoff appear in different places in the emitted command. If two expressions can both fail, swapping them can change the first error. A proof that only compares successful records will never detect that difference.
