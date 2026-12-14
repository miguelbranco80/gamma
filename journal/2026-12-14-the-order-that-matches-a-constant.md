# The order that matches a constant

What happens when a developer types the example's ID as a literal? Model checking every delivery of that order cannot distinguish a correct copy from a constant. Both direct and interrupted executions returned the expected receipt. A second edit changed only a lookup behind a branch that the example never took.

[The compiler](../compiler/src/verify/forward.rs) now records where the arguments came from. A top-level `"$args.id"` in a write or lookup body means that field must carry the original argument at each send. The checker follows aliases and saved state. It intersects known facts at each destination and revisits loops. A second way into a state can invalidate what seemed true on the first arrival. The compiler walks every decision after that calculation, even when no example visited it.

[Both edits](../04-bench/outcomes.test.mjs) now stop the build. When an example contradicts the contract, the user gets the actual bad value. When the examples agree but the compiler cannot follow the copy, the verdict is `unverified`. This distinction matters for a helper function that really is the identity.

The TypeScript used for the executions now comes from the same in-memory decision tree as the origin information and the control model. A test compares it byte for byte with a separate `gamma build`. This covers fresh instances and simple copies. It says nothing universal about a calculated price, arbitrary restored snapshot or the effect of a host operation.
