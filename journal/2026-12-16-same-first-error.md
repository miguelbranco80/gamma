# Would both orders fail the same way?

16 December 2026

The radio desk exposed a trap in a local variable. Giving a name to the right side of a comparison moves that calculation ahead of the left side. Previously we required at least one helper to succeed for every legal argument. But consider `12 / count` and `15 / bound`. The only time both fail, both report division by zero.

The [new check](../compiler/src/refine/scalar/records/order.rs) asks about two independent sets of valid arguments. At least one pair must exist. Can both calls fail with a different first error? The proof covers an arithmetic failure with the same outer operator after its operands succeed, or the same integer refinement rejecting the same return value. Earlier argument evaluation matters. A bare `Nat` rejection can identify the particular helper. Stack traces are outside Gamma's result.

The [small comparison](../04-bench/automatic/refine-call-matrix.mjs) gained six proofs. All six actual differences still block equivalence. In the [larger experiment](../04-bench/automatic/refine-error-matrix.mjs), we ran both generated clients on 4,048 input pairs. Of 253 program pairs, 192 differed and none received a proof. Of the 61 with matching observations, 38 received proofs including 16 where both helpers can fail. The other 23 stay open.

Equivalence can hold even if **every** call fails. A separate safety check is necessary to say that a program works.
