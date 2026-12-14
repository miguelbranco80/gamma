# The extra cent that passed 862 states

Both modeled payments have gross 10,001 cents. I changed the second release's fee to `gross / 100 + gross / 20000`. Its compiled decisions for those two callers were byte-for-byte identical. I ran the combined model anyway. TLC visited all 862 states and passed. The TypeScript code charged 201 cents instead of 200 on an order for 20,000.

The [new compiler path](../compiler/src/codegen_lean.rs) follows the pure helper calls in `payment`. It emits a result and separate safety conditions for all intermediate integer operations and declared refinements. The [rule](../04-bench/exp4-payments/proof/Rule.lean.in) independently fixes the identities, gross, positive net, conservation and the two inequalities for rounding. The [theorem](../04-bench/exp4-payments/proof/Preserve.lean.in) quantifies over arbitrary strings and every integer amount from one cent to a trillion cents. It requires safety in the conclusion. A narrower input predicate cannot make the proof easier.

Lean 4.22.0 checked each real release. Its axiom report listed `propext`, `Classical.choice` and `Quot.sound`. The changed fee failed that proof. I also had Lean prove the negation of the requirement at 20,000 for that edit. A failed proof alone might have been a limitation of the tactic.

The compiler still has to translate correctly. A task could call a different function, alter a value after calculation, or a host could serialize the wrong field. We still need independent observations at the actual send and recipient boundaries. The temporal and arithmetic checks address different failures.
