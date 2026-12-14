# A fractional cent in an integer

14 December 2026

The [payment contract](../03-designs/composition-and-embedding.md#what-does-the-caller-get) gives a concrete check on pure code. With an order for 10,001 cents, integer division by 100 gives a fee of 100. The checker folded constants using Rust integer division. Generated JavaScript used floating-point division. A developer could read a type of `Int` and receive a fractional cent.

The [TypeScript generator](../compiler/src/codegen_ts.rs) now divides integer operands using `BigInt` and converts the quotient back to the host number representation. Both paths truncate toward zero. Division by zero fails. Other arithmetic still uses host numbers. Large intermediate results remain a concern.

A related failure involved a valid input amount that became zero after computation. The compiler checked the literal and the initial input. The actual outgoing amount could still be zero. The [new regression](../04-bench/exp2-payout/tests/language-mutants.test.ts) changes the second check to `amount - amount`. The command now fails before either check commits. The control `amount + 0` records both commands with the expected amount. A different positive value could pass this refinement. The next application still needs an independent comparison with the authorized split.
