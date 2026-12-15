# What the code and the guard agree on

The source comparison in [the fee experiment](2026-12-15-before-the-guard.md) did the right thing when both sides contained the same calculation. They agreed. That was insufficient to certify the exact order the owner intended.

The [CI table](../scripts/send-evidence.mjs) now identifies each required request, operation, field and expected expression separately. It also records the count of lowered constructions, including cases where the same source line builds a retry. The author of a refactor can change helper or variable names without changing a request. A different calculation or another construction needs review. The [Lean proof](../04-bench/exp4-payments/proof/Rule.lean.in) remains a separate mathematical statement.

I ran the public verifier against the nine programs with executable rules. Seven support direct request comparisons. Twenty rules account for thirty-nine lowered constructions and sixty-six field or whole-record comparisons. I removed a construction for each of those twenty rules and separately changed the expected value of each of the thirty-five reported equalities. The gate rejected all fifty-five altered reports and the earlier division-by-fifty result. The [focused tests](../scripts/evidence.test.mjs) also remove a required flag, change an operation and substitute one field for another.

These counts measure coverage of the request construction. They do not say that a request reached the service or that the answer was true.
