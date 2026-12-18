# A false rule and a failed rule

18 December 2026

A price check reads `120 / cases > 0`. At 500 cases it returns false. At zero it throws. The old exchange comparison only needed to know whether the request was admitted. Both outcomes counted as refused. That lost information matters when asking if the implementation can execute safely.

Our first strict calculation job checked the handler and its destinations. It missed an arithmetic error inside `enforce`. The [query](../compiler/src/refine/scalar/guards.rs) now exposes two results per rule, whether it can be evaluated and whether it accepts. The [check](../compiler/bin/model/guard-calculations.mjs) can assume earlier predicates accepted, including the request predicate before checking a reply. Reversing the two rules reverses which premises are available.

The [store tests](../04-bench/automatic/guard-calculations.test.mjs) obtained a real claim before handing in the quote. They distinguish division by zero, safe refusal and approval, and check the exact durable rows after a failure. A second probe finds 411 inside a denominator, with no literal test input supplied to the solver. A wire-level example alone cannot guarantee an issuing decision exists.

Both assigned Writer rules were safe. Four payout guards concatenate a suffix or prefix, so their calculation needs a bound on string size. This question comes before whether those rules express the business requirement.
